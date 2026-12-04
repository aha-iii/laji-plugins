// API key storage for the standalone client. Encrypted with Electron
// `safeStorage` (OS keychain / DPAPI / libsecret backed) and written to
// `userData/secrets.bin`; decrypted only in the main process. When the OS
// provides no encryption backend the app refuses to store a key instead of
// falling back to plaintext.
//
// Trimmed from the host secrets store: the daemon-spawn env injection, the
// Windows user-env hydration and the settings-driven profile expansion are
// not needed here — the standalone client keeps a global key plus per-model
// keys.

import * as fs from "node:fs";
import * as path from "node:path";

import { legacyModelKeyIds } from "../shared/user-models";

export interface SecretLogger {
  error(msg: string): void;
  warn(msg: string): void;
}

/** Subset of Electron's `safeStorage`; injected so tests can supply a fake. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface SecretsFile {
  version: number;
  /** base64 of the safeStorage ciphertext (legacy global key). */
  apiKey?: string;
  /** Per-model encrypted keys (base64 ciphertext per model id). */
  modelKeys?: Record<string, string>;
}

const SECRETS_FILE_VERSION = 2;
const SECRETS_FILE_VERSION_LEGACY = 1;

export interface SecretStatus {
  present: boolean;
  envPresent: boolean;
  effective: boolean;
  encryptionAvailable: boolean;
}

const DAEMON_API_KEY_ENV_NAMES = ["LAJI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY"] as const;

function envApiKey(env: NodeJS.ProcessEnv): string | null {
  for (const name of DAEMON_API_KEY_ENV_NAMES) {
    const v = env[name]?.trim();
    if (v) return v;
  }
  return null;
}

export class SecretStore {
  private cached: string | null | undefined;
  private cachedModelKeys: Record<string, string> | undefined;

  constructor(
    private readonly file: string,
    private readonly safe: SafeStorageLike,
    private readonly log: SecretLogger,
  ) {}

  status(env: NodeJS.ProcessEnv = process.env): SecretStatus {
    const present = this.apiKey() !== null;
    const envPresent = envApiKey(env) !== null;
    return {
      present,
      envPresent,
      effective: present || envPresent,
      encryptionAvailable: this.safe.isEncryptionAvailable(),
    };
  }

  /** Decrypted global API key, or null when none is stored / decryption fails. */
  apiKey(): string | null {
    if (this.cached !== undefined) return this.cached;
    const file = this.readFile();
    this.cached = file?.apiKey ?? null;
    return this.cached;
  }

  modelApiKey(modelId: string): string | null {
    const id = modelId.trim();
    if (id === "") return null;
    const keys = this.allModelKeys();
    for (const candidate of [id, ...legacyModelKeyIds(id)]) {
      const key = keys[candidate];
      if (key !== undefined && key.trim() !== "") return key;
    }
    return null;
  }

  modelKeyPresent(modelId: string): boolean {
    return this.modelApiKey(modelId) !== null;
  }

  /** Resolve a key for a model: per-model stored key first, then global, then env. */
  resolveModelKey(modelId: string, env: NodeJS.ProcessEnv = process.env): string | null {
    return this.modelApiKey(modelId)?.trim() || this.apiKey()?.trim() || envApiKey(env);
  }

  /** Store a per-model key; empty string removes it. */
  setModelApiKey(modelId: string, key: string): void {
    const id = modelId.trim();
    if (id === "") return;
    const file = this.readFile() ?? { version: SECRETS_FILE_VERSION };
    const modelKeys = { ...(file.modelKeys ?? {}) };
    if (key.trim() === "") {
      delete modelKeys[id];
    } else {
      if (!this.safe.isEncryptionAvailable()) {
        throw new Error("OS encryption is not available (safeStorage); the API key was not stored");
      }
      modelKeys[id] = this.safe.encryptString(key.trim()).toString("base64");
    }
    this.writeFile({ ...file, version: SECRETS_FILE_VERSION, modelKeys });
    this.cachedModelKeys = undefined;
  }

  /** Store the global key; an empty string removes it. Throws when encryption is unavailable. */
  setApiKey(key: string): void {
    if (key === "") {
      const file = this.readFile();
      if (file?.modelKeys && Object.keys(file.modelKeys).length > 0) {
        this.writeFile({ version: SECRETS_FILE_VERSION, modelKeys: file.modelKeys });
      } else {
        try {
          fs.unlinkSync(this.file);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
      }
      this.cached = null;
      return;
    }
    if (!this.safe.isEncryptionAvailable()) {
      throw new Error("OS encryption is not available (safeStorage); the API key was not stored");
    }
    const file = this.readFile() ?? { version: SECRETS_FILE_VERSION };
    this.writeFile({
      ...file,
      version: SECRETS_FILE_VERSION,
      apiKey: this.safe.encryptString(key).toString("base64"),
    });
    this.cached = key;
  }

  private allModelKeys(): Record<string, string> {
    if (this.cachedModelKeys !== undefined) return this.cachedModelKeys;
    const file = this.readFile();
    const out: Record<string, string> = {};
    if (!file?.modelKeys) {
      this.cachedModelKeys = out;
      return out;
    }
    if (!this.safe.isEncryptionAvailable()) {
      this.cachedModelKeys = out;
      return out;
    }
    for (const [id, enc] of Object.entries(file.modelKeys)) {
      try {
        const plain = this.safe.decryptString(Buffer.from(enc, "base64"));
        if (plain.trim() !== "") out[id] = plain;
      } catch (e) {
        this.log.error(`model key ${id} could not be decrypted: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    this.cachedModelKeys = out;
    return out;
  }

  private readFile(): (SecretsFile & { apiKey?: string | null }) | null {
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      this.log.error(`secrets file unreadable: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
    try {
      const parsed = JSON.parse(text) as Partial<SecretsFile>;
      if (parsed.version !== SECRETS_FILE_VERSION && parsed.version !== SECRETS_FILE_VERSION_LEGACY) {
        this.log.warn("secrets file has an unknown layout; ignoring it");
        return null;
      }
      if (!this.safe.isEncryptionAvailable()) {
        this.log.warn("secrets file present but OS encryption is unavailable; stored keys cannot be used");
        return null;
      }
      let apiKey: string | null = null;
      if (typeof parsed.apiKey === "string") {
        const key = this.safe.decryptString(Buffer.from(parsed.apiKey, "base64"));
        apiKey = key === "" ? null : key;
      }
      return { version: parsed.version ?? SECRETS_FILE_VERSION_LEGACY, apiKey: apiKey ?? undefined, modelKeys: parsed.modelKeys };
    } catch (e) {
      this.log.error(`secrets file could not be decrypted: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  private writeFile(payload: SecretsFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
