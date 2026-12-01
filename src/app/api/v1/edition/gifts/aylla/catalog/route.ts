import { NextResponse } from "next/server";
import {
  editionProxyUnauthorizedResponse,
  validateAyllaProxyRequest,
  validateEditionProxyJsonBody,
} from "@/lib/edition/proxy-auth";
import { readPublishedAyllaCatalog } from "@/lib/edition/gifts/catalog-manager-store";
import { getCoreAyllaGiftService } from "@/lib/edition/gifts/aylla/instance";
import { withCoreAyllaRouteTrace } from "@/lib/edition/gifts/aylla/trace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return withCoreAyllaRouteTrace(request, "catalog", async () => {
    const proxyAuth = validateAyllaProxyRequest(request);
    if (!proxyAuth.ok) {
      return NextResponse.json(editionProxyUnauthorizedResponse(), { status: 401 });
    }

    const bodyCheck = validateEditionProxyJsonBody(request);
    if (!bodyCheck.ok) {
      return NextResponse.json({ success: false, error: bodyCheck.error }, { status: bodyCheck.status });
    }

    let body: { sessionToken?: string | null; editorialOnly?: boolean } = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const sessionToken = typeof body.sessionToken === "string" && body.sessionToken.trim()
      ? body.sessionToken.trim()
      : null;

    const service = getCoreAyllaGiftService();
    try {
      const catalog = await readPublishedAyllaCatalog();
      if (body.editorialOnly === true) {
        return NextResponse.json({ success: true, catalog, registryEnabled: false, items: [], myReservations: [] });
      }
      const snapshot = await service.getCatalogAvailability(sessionToken);
      const visible = catalog ? new Set(catalog.items.map((item) => item.id)) : null;
      return NextResponse.json({
        success: true,
        registryEnabled: snapshot.registryEnabled,
        otpChannels: snapshot.otpChannels,
        catalog,
        items: visible ? snapshot.items.filter((item) => visible.has(item.itemId)) : snapshot.items,
        myReservations: snapshot.myReservations,
      });
    } catch {
      return NextResponse.json(
        { success: false, error: "Serviço temporariamente indisponível." },
        { status: 503 }
      );
    }
  });
}
