import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { domainError, NativeTtsSpeakParamsSchema } from "@web-assist/contracts";

const execFileAsync = promisify(execFile);

export type CommandRunner = (
  executable: string,
  arguments_: string[],
  signal?: AbortSignal,
) => Promise<void>;

const runCommand: CommandRunner = async (executable, arguments_, signal) => {
  await execFileAsync(executable, arguments_, { maxBuffer: 64 * 1024, signal });
};

export class TtsCapability {
  constructor(private readonly run: CommandRunner = runCommand) {}

  async speak(input: unknown, signal?: AbortSignal): Promise<{ spoken: true }> {
    const parsed = NativeTtsSpeakParamsSchema.safeParse(input);
    if (!parsed.success) throw domainError("INVALID_MESSAGE", "Invalid TTS request");
    const arguments_: string[] = [];
    if (parsed.data.voice) arguments_.push("-v", parsed.data.voice);
    if (parsed.data.rate) arguments_.push("-r", String(parsed.data.rate));
    arguments_.push(parsed.data.text);
    await this.run("/usr/bin/say", arguments_, signal);
    return { spoken: true };
  }
}
