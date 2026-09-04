import { readFile } from "node:fs/promises";

const pauseFor = (milliseconds) =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

export async function readStableTextFile(
  file,
  {
    attempts = 10,
    pause = () => pauseFor(20),
    read = (target) => readFile(target, "utf8"),
    validate = () => true,
  } = {},
) {
  if (!Number.isInteger(attempts) || attempts < 2) {
    throw new TypeError("stable file reads require at least two attempts");
  }
  let previous;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const current = await read(file);
    if (!validate(current)) {
      previous = undefined;
      if (attempt + 1 < attempts) await pause();
      continue;
    }
    if (current === previous) return current;
    previous = current;
    if (attempt + 1 < attempts) await pause();
  }
  throw new Error(`${file} did not stabilize after ${attempts} reads`);
}
