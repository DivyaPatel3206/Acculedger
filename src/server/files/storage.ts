import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getEnv } from "@/lib/env";

export interface StorageAdapter {
  readonly name: "local" | "s3";
  put(key: string, bytes: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Short-lived URL. Only call after the caller has been authorized for the owning document. */
  presignGet(key: string, ttlSeconds: number): Promise<string>;
}
export const KEY_RE = /^org\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/;
export const objectKey = (orgId: string, docId: string) => `org/${orgId}/${docId}`;
export const PRESIGN_TTL_SECONDS = 300;

const sign = (key: string, exp: number) =>
  createHmac("sha256", getEnv().BETTER_AUTH_SECRET).update(`${key}.${exp}`).digest("hex");
export function verifyLocalSignature(key: string, exp: number, sig: string) {
  if (!KEY_RE.test(key) || !Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  const a = Buffer.from(sign(key, exp)), b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** LOCAL DEVELOPMENT ONLY: files on disk under .local-storage/, served through an HMAC-signed, expiring route. Refused in production. */
export class LocalDevStorage implements StorageAdapter {
  readonly name = "local" as const;
  constructor(private root = path.resolve(".local-storage")) {}
  private p(key: string) {
    if (!KEY_RE.test(key)) throw new Error("invalid storage key");
    return path.join(this.root, key);
  }
  async put(key: string, bytes: Buffer) {
    await mkdir(path.dirname(this.p(key)), { recursive: true });
    await writeFile(this.p(key), bytes, { mode: 0o600 });
  }
  async get(key: string) {
    return readFile(this.p(key));
  }
  async presignGet(key: string, ttl: number) {
    const exp = Math.floor(Date.now() / 1000) + ttl;
    return `/api/files/${key}?exp=${exp}&sig=${sign(key, exp)}`;
  }
}

/** Private S3 bucket (no public ACLs). Credentials come from the standard AWS provider chain / env. */
export class S3Storage implements StorageAdapter {
  readonly name = "s3" as const;
  constructor(private bucket: string, private region: string) {}
  private async client() {
    const { S3Client } = await import("@aws-sdk/client-s3");
    return new S3Client({ region: this.region });
  }
  async put(key: string, bytes: Buffer, mime: string) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    await (await this.client()).send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: mime, ServerSideEncryption: "AES256" }),
    );
  }
  async get(key: string) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const r = await (await this.client()).send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  async presignGet(key: string, ttl: number) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
    return getSignedUrl(await this.client(), new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: ttl });
  }
}

let cached: StorageAdapter | undefined;
export function getStorage(): StorageAdapter {
  if (cached) return cached;
  const e = getEnv();
  if (e.S3_BUCKET) return (cached = new S3Storage(e.S3_BUCKET, e.AWS_REGION));
  if (e.NODE_ENV === "production") throw new Error("S3_BUCKET must be configured in production; the local adapter is development-only");
  return (cached = new LocalDevStorage());
}
