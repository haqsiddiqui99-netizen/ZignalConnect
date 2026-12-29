import { getSession } from "@/lib/auth";
import { readBackup } from "@/lib/backup-file";

export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const session = await getSession();
  if (session?.kind !== "operator") return new Response("Not found", { status: 404 });
  const { name } = await params;
  const file = readBackup(name);
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(file), {
    headers: { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
  });
}
