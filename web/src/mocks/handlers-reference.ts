import { http, HttpResponse } from "msw";

import type { components } from "@/api/schema";

type ReferenceList = components["schemas"]["ReferenceListOut"];

const API = "/api/v1";

/** In-memory reference lists: uploads count non-empty data lines of the CSV after the header. */
export const referenceLists: ReferenceList[] = [];

export const referenceHandlers = [
  http.get(`${API}/reference-lists`, () => HttpResponse.json(referenceLists)),
  http.post(`${API}/reference-lists`, async ({ request }) => {
    const form = await request.formData();
    const file = form.get("file") as File | null;
    const lines = file ? (await file.text()).split(/\r?\n/).slice(1).filter((line) => line.trim()) : [];
    const id = referenceLists.length + 1;
    const active = form.get("activate") === "true";
    if (active) referenceLists.forEach((list) => { list.is_active = false; });
    referenceLists.unshift({ id, label: String(form.get("label") || file?.name || "Danh sách"), item_count: lines.length, is_active: active, created_at: new Date().toISOString() });
    return HttpResponse.json({ list_id: id, item_count: lines.length, skipped_rows: [] }, { status: 201 });
  }),
  http.post(`${API}/reference-lists/:id/activate`, ({ params }) => {
    referenceLists.forEach((list) => { list.is_active = list.id === Number(params.id); });
    return HttpResponse.json(referenceLists.find((list) => list.id === Number(params.id)));
  }),
];
