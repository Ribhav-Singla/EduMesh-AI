import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    status: "ok",
    llm: process.env.GROQ_API_KEY ? "groq" : "deterministic_demo",
  });
}
