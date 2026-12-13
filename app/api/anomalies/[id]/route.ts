import { NextRequest, NextResponse } from "next/server";
import { updateAnomalyStatus } from "@/lib/db";
import { errorResponse } from "@/lib/api-helpers";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as { status?: "open" | "resolved" };
    if (body.status !== "open" && body.status !== "resolved") {
      return NextResponse.json(
        { error: "Status must be 'open' or 'resolved'." },
        { status: 400 }
      );
    }
    const updated = updateAnomalyStatus(id, body.status);
    if (!updated) {
      return NextResponse.json({ error: "Anomaly not found." }, { status: 404 });
    }
    return NextResponse.json({ anomaly: updated });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
