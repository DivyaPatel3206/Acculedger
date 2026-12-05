import { NextResponse } from "next/server";
import { getHealth } from "@/server/services/health.service";
export function GET() {
  return NextResponse.json(getHealth());
}
