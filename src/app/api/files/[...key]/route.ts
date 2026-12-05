import { getStorage, LocalDevStorage, verifyLocalSignature } from "@/server/files/storage";

/** Development-only file endpoint for the local adapter. Access = a valid, unexpired HMAC signature minted after authorization. */
export async function GET(req: Request, ctx: { params: Promise<{ key: string[] }> }) {
  const st = getStorage();
  if (!(st instanceof LocalDevStorage)) return new Response("Not found", { status: 404 });
  const key = (await ctx.params).key.join("/");
  const u = new URL(req.url);
  if (!verifyLocalSignature(key, Number(u.searchParams.get("exp")), u.searchParams.get("sig") ?? ""))
    return new Response("Link expired or invalid", { status: 403 });
  try {
    const bytes = await st.get(key);
    const type = bytes[0] === 0x25 ? "application/pdf" : bytes[0] === 0x89 ? "image/png" : "image/jpeg";
    return new Response(new Uint8Array(bytes), {
      headers: { "content-type": type, "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-disposition": "inline" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
