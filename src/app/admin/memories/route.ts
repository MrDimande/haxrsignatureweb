import type { NextRequest } from "next/server";
import { ADMIN_SESSION_COOKIE } from "@/lib/admin/constants";
import { isV2DatabaseSession, validateDatabaseSession } from "@/lib/admin/admin-sessions.repository";
import { proxyMemoriesStudio } from "@/lib/admin/memories-studio-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: NextRequest) {
  return proxyMemoriesStudio(request, {
    async authenticate() {
      const token = request.cookies.get(ADMIN_SESSION_COOKIE)?.value;
      if (!isV2DatabaseSession(token)) return null;
      const session = await validateDatabaseSession(token);
      if (!session.valid || session.user.status !== "active") return null;
      return session.user.role === "OWNER" || session.user.role === "ADMIN" ? session.user.id : null;
    },
    credentialRecipients: process.env.MEMORIES_PRIVATE_CREDENTIAL_RECIPIENTS,
    allowedOperators: process.env.MEMORIES_STUDIO_OPERATOR_IDS ?? "",
    coreOrigin: process.env.MEMORIES_STUDIO_CORE_ORIGIN ?? "",
    editionOrigin: process.env.MEMORIES_STUDIO_EDITION_ORIGIN ?? "",
    serviceSecret: process.env.ADMIN_MODERATION_SECRET?.trim() ?? "",
    editionVercelBypassSecret: process.env.HAXR_EDITION_VERCEL_BYPASS_SECRET?.trim() ?? "",
    fetch,
    audit: (record) => console.info(JSON.stringify(record)),
  });
}

export { handle as GET, handle as POST };
