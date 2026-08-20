import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { domainError } from "@web-assist/contracts";
import { z } from "zod";

const execFileAsync = promisify(execFile);

const SpeakRequestSchema = z
  .object({
    text: z.string().min(1).max(20_000),
    voice: z
      .string()
      .regex(/^[\p{L}\p{N}_. -]{1,80}$/u)
      .optional(),
    rate: z.number().int().min(90).max(500).optional(),
  })
  .strict();

export type CommandRunner = (executable: string, arguments_: string[]) => Promise<void>;

const runCommand: CommandRunner = async (executable, arguments_) => {
  await execFileAsync(executable, arguments_, { maxBuffer: 64 * 1024 });
};

export class TtsCapability {
  constructor(private readonly run: CommandRunner = runCommand) {}

  async speak(input: unknown): Promise<{ spoken: true }> {
    const parsed = SpeakRequestSchema.safeParse(input);
    if (!parsed.success) throw domainError("INVALID_MESSAGE", "Invalid TTS request");
    const arguments_: string[] = [];
    if (parsed.data.voice) arguments_.push("-v", parsed.data.voice);
    if (parsed.data.rate) arguments_.push("-r", String(parsed.data.rate));
    arguments_.push(parsed.data.text);
    await this.run("/usr/bin/say", arguments_);
    return { spoken: true };
  }
}
