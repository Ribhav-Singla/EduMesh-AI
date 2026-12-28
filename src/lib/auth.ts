import argon2 from "argon2";
import { SignJWT, jwtVerify } from "jose";
import type { NextRequest } from "next/server";
import { query } from "./database";

type UserRow = {
  id: string;
  email: string;
  name: string;
  role: string;
  owner_id: string | null;
  password_hash: string;
};

function secretKey() {
  const secret = process.env.JWT_SECRET_KEY || (
    process.env.NODE_ENV === "production"
      ? ""
      : "change-this-development-secret-use-at-least-32-bytes"
  );
  if (new TextEncoder().encode(secret).length < 32) {
    throw new Error("JWT_SECRET_KEY must contain at least 32 bytes.");
  }
  return new TextEncoder().encode(secret);
}

export async function createAccessToken(userId: string) {
  const lifetime = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || 30);
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${lifetime}m`)
    .sign(secretKey());
}

export async function currentUser(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    throw new ApiError(401, "Missing bearer token");
  }
  let userId: string;
  try {
    const { payload } = await jwtVerify(authorization.slice(7).trim(), secretKey(), {
      algorithms: ["HS256"],
    });
    if (typeof payload.sub !== "string") throw new Error("Token subject is missing");
    userId = payload.sub;
  } catch {
    throw new ApiError(401, "Invalid token");
  }
  const result = await query<UserRow>(
    "SELECT id, email, name, role, owner_id FROM users WHERE id = $1",
    [userId],
  );
  const user = result.rows[0];
  if (!user) throw new ApiError(401, "User not found");
  if (user.role !== "admin") throw new ApiError(403, "Admin account required");
  return user;
}

export async function verifyPassword(password: string, hash: string) {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
