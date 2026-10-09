export const RECORDING_FORMAT = `# Web Assist recording v3

Run status and recording completeness are separate from task_outcome evidence.
task_outcome only evaluates declared conditions at observedAt, not general business success.
inputs.jsonl contains immutable message/tools definitions. Each request in session.jsonl
has ordered messageIds, optional toolsId, bodyKeys and encoding=input_refs_v1.
Gemini uses messageField=contents. Missing/null/empty fields keep their meaning.
Each ID contains SHA-256 of sorted-key JSON. Assets are relative files in assets/.
Storage deduplicates per conversation and storage scope; exports combine session inputs.
Unzip and run: node expand-requests.mjs <session-directory> > requests.jsonl
The script checks all references and hashes; it exits on damage without pretending success.
Latest-request export in the app continues to produce one complete HTTP request body.
`;
export const OFFLINE_EXPAND_SCRIPT = String.raw`import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
const directory=process.argv[2] || '.';
const lines=async name=>(await readFile(path.join(directory,name),'utf8')).split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
const stable=value=>JSON.stringify(canonical(value));
function canonical(value) {
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
const definitions=new Map();
for(const definition of await lines('inputs.jsonl')) {
  const prefix=definition.type==='message'?'m_':definition.type==='tools'?'t_':null;
  if(!prefix || definition.id!==prefix+createHash('sha256').update(stable(definition.data)).digest('hex'))throw Error('corrupt input definition');
  if(definitions.has(definition.id) && stable(definitions.get(definition.id).data)!==stable(definition.data))throw Error('input collision');
  definitions.set(definition.id,definition);
}
function resolve(id,type) {
  const definition=definitions.get(id);
  if(!definition || definition.type!==type)throw Error('missing input '+id);
  return definition.data;
}
const session=await lines('session.jsonl');
const footer=session.findLast(row=>row.type==='session_end');
const incomplete=!footer || footer.complete!==true || session.some(row=>row.reason==='request_capture_missing' || row.incomplete===true);
if(incomplete)process.stderr.write('Source recording is incomplete; only saved requests were expanded.\n');
for(const row of session)if(row.type==='request') {
  if(row.encoding!=='input_refs_v1' || row.incomplete)throw Error('incomplete request '+row.id);
  const data={...row.data};
  if(Object.hasOwn(row,'messageIds')) {
    if(!Array.isArray(row.messageIds) || !['messages','contents'].includes(row.messageField || 'messages'))throw Error('invalid messages');
    data[row.messageField || 'messages']=row.messageIds.map(id=>resolve(id,'message'));
  }
  if(Object.hasOwn(row,'toolsId'))data.tools=resolve(row.toolsId,'tools');
  if(!Array.isArray(row.bodyKeys) || new Set(row.bodyKeys).size!==row.bodyKeys.length || row.bodyKeys.length!==Object.keys(data).length || row.bodyKeys.some(key=>typeof key!=='string'||!Object.hasOwn(data,key)))throw Error('invalid body keys');
  const {encoding,messageIds,messageField,toolsId,bodyKeys,...expanded}=row;
  expanded.data=Object.fromEntries(bodyKeys.map(key=>[key,data[key]]));
  process.stdout.write(JSON.stringify(expanded)+'\n');
}
`;
