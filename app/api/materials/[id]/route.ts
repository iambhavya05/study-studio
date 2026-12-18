import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  deleteMaterial,
  updateMaterial,
} from "@/lib/materials/store";
import { assertMaterialOwnership, withUserScope } from "@/lib/auth/guards";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await connection();
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      const material = await assertMaterialOwnership(id, scope);
      return NextResponse.json({ material });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMaterialOwnership(id, scope);
      const body = (await req.json()) as {
      title?: unknown;
      is_active?: unknown;
    };

    if (body.title === undefined && body.is_active === undefined) {
      return NextResponse.json(
        { error: "Provide at least one field to update (title or is_active)." },
        { status: 400 }
      );
    }

    let title: string | undefined;
    if (body.title !== undefined) {
      if (typeof body.title !== "string" || !body.title.trim()) {
        return NextResponse.json(
          { error: "Material title must be a non-empty string." },
          { status: 400 }
        );
      }
      title = body.title.trim();
    }

    let isActive: boolean | 0 | 1 | undefined;
    if (body.is_active !== undefined) {
      if (
        typeof body.is_active === "boolean" ||
        body.is_active === 0 ||
        body.is_active === 1
      ) {
        isActive = body.is_active;
      } else {
        return NextResponse.json(
          { error: "is_active must be a boolean or 0 | 1." },
          { status: 400 }
        );
      }
    }

    const updated = await updateMaterial(id, {
      title,
      is_active: isActive,
    });
    if (!updated) {
      return NextResponse.json(
        { error: "Study material not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ material: updated });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertMaterialOwnership(id, scope);
      const rawKeep = req.nextUrl.searchParams.get("keepUserAnnotations");
    let keepUserAnnotations = true;

    if (rawKeep !== null) {
      const normalized = rawKeep.trim().toLowerCase();
      if (normalized === "true" || normalized === "1") {
        keepUserAnnotations = true;
      } else if (normalized === "false" || normalized === "0") {
        keepUserAnnotations = false;
      } else {
        return NextResponse.json(
          { error: "keepUserAnnotations must be 'true' or 'false'." },
          { status: 400 }
        );
      }
    }

    const res = await deleteMaterial(id, keepUserAnnotations);
    if (!res) {
      return NextResponse.json(
        { error: "Study material not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      ok: true,
      id,
      keepUserAnnotations,
      deletedChunkCount: res.deletedChunkIds.length,
    });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
