import { handleStagingRequest } from "@/lib/staging-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return handleStagingRequest(request, (await context.params).path);
}
