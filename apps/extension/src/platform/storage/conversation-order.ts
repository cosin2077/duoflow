import type { Conversation } from "@duoflow/contracts";
import Dexie, { type DBCoreTransaction } from "dexie";

interface Order {
  id: string;
  token: string;
  ids: Conversation["messageIds"];
}
type Header = Omit<Conversation, "messageIds"> & { orderToken: string };

// Keep the public Dexie table API intact, including bulk reads, exports and reverse cursors.
// Existing inline rows migrate lazily on the first write. The header owns revision/CAS.
// Order tokens are unique even across rollbacks, imports and concurrent extension contexts.
export function installConversationOrder(db: Dexie) {
  db.use({
    stack: "dbcore",
    level: -3,
    name: "conversation-order",
    create(core) {
      if (!core.schema.tables.some((table) => table.name === "conversationOrder")) {
        return core;
      }
      const orders = core.table("conversationOrder");
      const cache = new Map<string, Order>();
      function remember(order: Order) {
        if (cache.size >= 4) cache.delete(cache.keys().next().value!);
        cache.set(order.id, order);
      }
      function join(trans: DBCoreTransaction, row: Header | Conversation | undefined) {
        if (!row || !("orderToken" in row)) return Dexie.Promise.resolve(row);
        const { orderToken, ...header } = row;
        const cached = cache.get(row.id);
        const read =
          cached?.token === orderToken
            ? Dexie.Promise.resolve(cached)
            : orders.get({ trans, key: row.id });
        return read.then((order: Order | undefined) => {
          if (!order || order.token !== orderToken)
            throw new Error("Missing or stale conversation order");
          remember(order);
          return { ...header, messageIds: order.ids.slice() };
        });
      }
      return {
        transaction(stores, mode, options) {
          return core.transaction(
            stores.includes("conversations") && !stores.includes("conversationOrder")
              ? [...stores, "conversationOrder"]
              : stores,
            mode,
            options,
          );
        },
        table(name) {
          const table = core.table(name);
          if (name !== "conversations") return table;
          return {
            ...table,
            get(req) {
              return table.get(req).then((row) => join(req.trans, row));
            },
            getMany(req) {
              return table
                .getMany(req)
                .then((rows) => Dexie.Promise.all(rows.map((row) => join(req.trans, row))));
            },
            query(req) {
              return table
                .query(req)
                .then((result) =>
                  req.values
                    ? Dexie.Promise.all(result.result.map((row) => join(req.trans, row))).then(
                        (result) => ({ result }),
                      )
                    : result,
                );
            },
            openCursor(req) {
              return table.openCursor(req).then((cursor) => {
                if (!cursor || !req.values) return cursor;
                let value: unknown;
                return new Proxy(cursor, {
                  get(target, key) {
                    if (key === "value") return value;
                    if (key === "start")
                      return (next: () => void) =>
                        target.start(() => {
                          join(req.trans, target.value)
                            .then((row) => {
                              value = row;
                              next();
                            })
                            .catch((error) => target.fail(error));
                        });
                    const prop = Reflect.get(target, key, target);
                    return typeof prop === "function" ? prop.bind(target) : prop;
                  },
                });
              });
            },
            mutate(req) {
              const trans = req.trans;
              if (req.type === "delete" || req.type === "deleteRange") {
                return table.mutate(req).then((result) => {
                  if (result.numFailures) {
                    trans.abort();
                    return result;
                  }
                  return orders.mutate(req).then((write) => {
                    if (write.numFailures) trans.abort();
                    return result;
                  });
                });
              }
              const values = req.values as readonly Conversation[];
              // Only reuse an order after verifying its token against this transaction's header.
              const candidates = values.filter(
                (v) => v.messageIds.length >= 256 && cache.has(v.id),
              );
              const prior = candidates.length
                ? table.getMany({ trans, keys: candidates.map((v) => v.id) })
                : Dexie.Promise.resolve([]);
              return prior.then((headers) => {
                const tokens = new Map(candidates.map((v, i) => [v.id, headers[i]?.orderToken]));
                const changed: Order[] = [];
                const inline: string[] = [];
                const encoded = values.map((row) => {
                  const { id, messageIds, ...rest } = row;
                  if (messageIds.length < 256) {
                    if (req.type === "put") inline.push(id);
                    return row;
                  }
                  const cached = cache.get(id);
                  if (
                    cached &&
                    cached.token === tokens.get(id) &&
                    cached.ids.length === messageIds.length &&
                    cached.ids.every((v, i) => v === messageIds[i])
                  ) {
                    return { ...rest, id, orderToken: cached.token };
                  }
                  const order = { id, ids: messageIds.slice(), token: crypto.randomUUID() };
                  changed.push(order);
                  return { ...rest, id, orderToken: order.token };
                });
                return table.mutate({ ...req, values: encoded }).then((result) => {
                  if (result.numFailures) {
                    trans.abort();
                    return result;
                  }
                  const writes = [];
                  if (inline.length)
                    writes.push(orders.mutate({ type: "delete", keys: inline, trans }));
                  if (changed.length)
                    writes.push(orders.mutate({ type: "put", values: changed, trans }));
                  return Dexie.Promise.all(writes).then((results) => {
                    if (results.some((r) => r.numFailures)) trans.abort();
                    else for (const order of changed) remember(order);
                    return result;
                  });
                });
              });
            },
          };
        },
      };
    },
  });
}
