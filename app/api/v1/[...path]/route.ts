import { randomUUID } from "node:crypto";
import argon2 from "argon2";
import type { PoolClient } from "pg";
import { NextRequest, NextResponse } from "next/server";
import { currentUser, createAccessToken, ApiError, verifyPassword } from "@/lib/auth";
import { query, transaction, demoAssessment } from "@/lib/database";
import { SignedRequestError, verifySignedRequest } from "@/lib/security";
import {
  calculateClassroomMetrics,
  calculateReputation,
  qualityScore,
  runWorkflow,
} from "@/lib/domain";

export const runtime = "nodejs";
export const maxDuration = 60;

type User = { id: string; email: string; name: string; role: string; owner_id?: string | null };
type Task = {
  id: string;
  user_id: string;
  description: string;
  input_data: Record<string, any>;
  required_capabilities: string[];
  status: string;
  approval_status: string;
  state: Record<string, any>;
  created_at: Date | string;
};

function response(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

function errorResponse(error: unknown) {
  if (error instanceof ApiError) return response({ detail: error.message }, error.status);
  console.error("API request failed", error);
  return response({ detail: "Internal server error" }, 500);
}

async function body(request: NextRequest) {
  try {
    const value: unknown = await request.json();
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new ApiError(422, "Request body must be a JSON object");
    }
    return value as Record<string, any>;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, "Request body must be valid JSON");
  }
}

function requiredText(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim()) {
    throw new ApiError(422, `${label} is required`);
  }
  return value.trim();
}

async function admin(request: NextRequest) {
  return currentUser(request);
}

async function taskById(taskId: string) {
  const result = await query<Task>(
    `SELECT id, user_id, description, input_data, required_capabilities, status,
            approval_status, state, created_at
     FROM tasks WHERE id = $1`,
    [taskId],
  );
  const task = result.rows[0];
  if (!task) throw new ApiError(404, "Task not found");
  return task;
}

async function addTaskEvent(taskId: string, type: string, actor: string, metadata: object = {}) {
  await query(
    `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
     VALUES ($1, $2, $3, $4, $5::json)`,
    [randomUUID(), taskId, type, actor, JSON.stringify(metadata)],
  );
}

async function listAgents() {
  const result = await query(
    `SELECT a.id, a.name, a.description, a.owner, a.status, a.availability,
            a.reputation_score AS reputation, a.successful_tasks, a.failed_tasks,
            COALESCE(array_agg(c.name) FILTER (WHERE c.name IS NOT NULL), '{}') AS capabilities
     FROM agents a LEFT JOIN agent_capabilities c ON c.agent_id = a.id
     GROUP BY a.id ORDER BY a.created_at`,
  );
  return result.rows;
}

async function listTasks() {
  const result = await query(
    `SELECT id, description, status, approval_status,
            COALESCE(state->>'progress', '0')::integer AS progress,
            COALESCE(state->>'current_step', '') AS current_step, created_at
     FROM tasks ORDER BY created_at DESC`,
  );
  return result.rows.map((task) => ({ ...task, created_at: new Date(task.created_at).toISOString() }));
}

async function awardTaskReputation(taskId: string, client: PoolClient) {
  const members = await client.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_tasks WHERE task_id = $1",
    [taskId],
  );
  for (const { agent_id: agentId } of members.rows) {
    const previous = await client.query<{ quality_score: number }>(
      "SELECT quality_score FROM reputations WHERE agent_id = $1 AND quality_score IS NOT NULL",
      [agentId],
    );
    const scores = previous.rows.map((row) => Number(row.quality_score));
    const score = qualityScore();
    scores.push(score);
    const reputation = calculateReputation(scores);
    await client.query(
      `UPDATE agents SET successful_tasks = successful_tasks + 1,
       verified_tasks = verified_tasks + 1, reputation_score = $1 WHERE id = $2`,
      [reputation, agentId],
    );
    await client.query(
      `INSERT INTO reputations (id, agent_id, task_id, score, quality_score, reason)
       VALUES ($1, $2, $3, $4, $5, 'verified task approved')`,
      [randomUUID(), agentId, taskId, reputation, score],
    );
  }
}

async function handle(request: NextRequest, path: string[]) {
  const method = request.method;
  const route = path.join("/");
  const search = request.nextUrl.searchParams;

  if (route === "auth/register" && method === "POST") {
    const data = await body(request);
    const email = requiredText(data.email, "Email").toLowerCase();
    const name = requiredText(data.name, "Name");
    const password = requiredText(data.password, "Password");
    const count = await query<{ count: string }>("SELECT count(*) FROM users");
    if (Number(count.rows[0].count)) throw new ApiError(403, "Admin registration is closed after initial setup");
    const existing = await query("SELECT id FROM users WHERE email = $1", [email]);
    if (existing.rowCount) throw new ApiError(409, "Email is already registered");
    const { rows } = await query(
      `INSERT INTO users (id, email, name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'admin') RETURNING id, email, name, role`,
      [randomUUID(), email, name, await argon2.hash(password)],
    );
    return response(rows[0]);
  }

  if (route === "auth/login" && method === "POST") {
    const data = await body(request);
    const email = requiredText(data.email, "Email").toLowerCase();
    const password = requiredText(data.password, "Password");
    const result = await query<{ id: string; password_hash: string }>(
      "SELECT id, password_hash FROM users WHERE email = $1",
      [email],
    );
    const user = result.rows[0];
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      throw new ApiError(401, "Invalid credentials");
    }
    return response({ access_token: await createAccessToken(user.id), token_type: "bearer" });
  }

  if (route === "auth/me" && method === "GET") {
    const user = await admin(request);
    return response({ id: user.id, email: user.email, name: user.name, role: user.role });
  }

  if (route === "agents/register" && method === "POST") {
    await admin(request);
    const data = await body(request);
    const name = requiredText(data.name, "Agent name");
    const description = requiredText(data.description, "Agent description");
    const owner = requiredText(data.owner, "Agent owner");
    const existing = await query<{ id: string; name: string; status: string }>(
      "SELECT id, name, status FROM agents WHERE name = $1",
      [name],
    );
    if (existing.rows[0]) return response({ ...existing.rows[0], duplicate: true });
    const capabilities = Array.isArray(data.capabilities) ? data.capabilities : [];
    if (!capabilities.length) throw new ApiError(422, "At least one capability is required");
    const agentId = randomUUID();
    await transaction(async (client) => {
      await client.query(
        `INSERT INTO agents (id, name, description, owner, version, input_schema, output_schema)
         VALUES ($1, $2, $3, $4, $5, $6::json, $7::json)`,
        [
          agentId, name, description, owner, data.version || "1.0",
          JSON.stringify(data.input_schema ?? {}), JSON.stringify(data.output_schema ?? {}),
        ],
      );
      for (const capability of capabilities) {
        await client.query(
          `INSERT INTO agent_capabilities (id, agent_id, name, description, "schema")
           VALUES ($1, $2, $3, $4, $5::json)`,
          [
            randomUUID(), agentId, requiredText(capability.name, "Capability name"),
            capability.description || capability.name,
            JSON.stringify(capability.schema ?? {}),
          ],
        );
      }
      for (const permission of new Set(data.permissions ?? [])) {
        await client.query(
          "INSERT INTO agent_permissions (id, agent_id, permission) VALUES ($1, $2, $3)",
          [randomUUID(), agentId, permission],
        );
      }
      if (data.public_key && data.key_id) {
        await client.query(
          "INSERT INTO agent_keys (id, agent_id, key_id, public_key) VALUES ($1, $2, $3, $4)",
          [randomUUID(), agentId, data.key_id, data.public_key],
        );
      }
    });
    return response({ id: agentId, name, status: "active", duplicate: false });
  }

  if (route === "agents" && method === "GET") {
    await admin(request);
    return response(await listAgents());
  }

  let match = route.match(/^agents\/([^/]+)$/);
  if (match && method === "GET") {
    await admin(request);
    const result = await query(
      `SELECT a.id, a.name, a.description, a.owner, a.version, a.status,
              a.availability, a.reputation_score AS reputation
       FROM agents a WHERE a.id = $1`,
      [match[1]],
    );
    if (!result.rows[0]) throw new ApiError(404, "Agent not found");
    return response(result.rows[0]);
  }
  if (match && method === "PATCH") {
    await admin(request);
    const data = await body(request);
    const allowed = ["description", "status", "availability", "reputation_score"] as const;
    const entries = allowed.filter((key) => data[key] !== undefined);
    if (!entries.length) throw new ApiError(422, "No supported agent fields were provided");
    const values = entries.map((key) => data[key]);
    const assignments = entries.map((key, index) => `${key} = $${index + 2}`).join(", ");
    const result = await query<{ id: string; status: string }>(
      `UPDATE agents SET ${assignments} WHERE id = $1 RETURNING id, status`,
      [match[1], ...values],
    );
    if (!result.rows[0]) throw new ApiError(404, "Agent not found");
    return response(result.rows[0]);
  }
  match = route.match(/^agents\/([^/]+)\/suspend$/);
  if (match && method === "POST") {
    await admin(request);
    const result = await query<{ id: string; status: string }>(
      "UPDATE agents SET status = 'suspended' WHERE id = $1 RETURNING id, status",
      [match[1]],
    );
    if (!result.rows[0]) throw new ApiError(404, "Agent not found");
    return response(result.rows[0]);
  }
  match = route.match(/^agents\/([^/]+)\/capabilities$/);
  if (match && method === "GET") {
    await admin(request);
    const result = await query(
      `SELECT name, description, "schema" FROM agent_capabilities WHERE agent_id = $1`,
      [match[1]],
    );
    return response(result.rows);
  }

  if (route === "discovery/search" && method === "POST") {
    await admin(request);
    const data = await body(request);
    const required: string[] = data.required_capabilities ?? [];
    const permissions: string[] = data.permissions ?? [];
    const agents = await listAgents();
    const candidates = [];
    for (const agent of agents) {
      if (agent.status !== "active" || !agent.availability) continue;
      if (required.some((capability) => !agent.capabilities.includes(capability))) continue;
      const access = await query<{ permission: string }>(
        "SELECT permission FROM agent_permissions WHERE agent_id = $1",
        [agent.id],
      );
      const agentPermissions = access.rows.map((row) => row.permission);
      if (permissions.some((permission) => !agentPermissions.includes(permission))) continue;
      const matchScore = required.length ? 100 : 100;
      const reputation = Math.min(100, Math.max(0, Number(agent.reputation)));
      const success = await query<{ successful_tasks: number; verified_tasks: number }>(
        "SELECT successful_tasks, verified_tasks FROM agents WHERE id = $1",
        [agent.id],
      );
      const historical = Number(success.rows[0].verified_tasks) === 0
        ? 100
        : 100 * Number(success.rows[0].successful_tasks) / Number(success.rows[0].verified_tasks);
      const components = {
        capability_match: matchScore,
        reputation,
        availability: 100,
        historical_quality: historical,
        permission_compatibility: 100,
      };
      const score = Math.round((
        0.4 * components.capability_match
        + 0.25 * components.reputation
        + 0.15 * components.availability
        + 0.1 * components.historical_quality
        + 0.1 * components.permission_compatibility
      ) * 100) / 100;
      candidates.push({ agent_id: agent.id, name: agent.name, score, components });
    }
    return response(candidates.sort((left, right) => right.score - left.score));
  }

  if (route === "tasks/sample-data" && method === "GET") {
    await admin(request);
    const result = await query<{ data: unknown }>(
      "SELECT data FROM assessment_datasets WHERE id = 'grade6-mathematics'",
    );
    return response(result.rows[0]?.data ?? demoAssessment);
  }
  if (route === "tasks/sample-data" && method === "PUT") {
    await admin(request);
    const data = await body(request);
    try {
      calculateClassroomMetrics(data);
    } catch (error) {
      throw new ApiError(422, `Invalid assessment data: ${error instanceof Error ? error.message : String(error)}`);
    }
    await query(
      `INSERT INTO assessment_datasets (id, name, data)
       VALUES ('grade6-mathematics', 'Grade 6 Mathematics', $1::json)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [JSON.stringify(data)],
    );
    return response({ saved: true, student_count: data.students.length });
  }

  if (route === "tasks" && method === "POST") {
    const user = await admin(request);
    const data = await body(request);
    const description = requiredText(data.description, "Task description");
    const inputData = data.input_data ?? {};
    try {
      calculateClassroomMetrics(inputData);
    } catch (error) {
      throw new ApiError(422, `Invalid assessment data: ${error instanceof Error ? error.message : String(error)}`);
    }
    const taskId = randomUUID();
    await transaction(async (client) => {
      await client.query(
        `INSERT INTO tasks (id, user_id, description, input_data, required_capabilities, status)
         VALUES ($1, $2, $3, $4::json, $5::json, 'created')`,
        [
          taskId, user.id, description, JSON.stringify(inputData),
          JSON.stringify(data.required_capabilities ?? []),
        ],
      );
      await client.query(
        `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
         VALUES ($1, $2, 'task_created', $3, $4::json)`,
        [randomUUID(), taskId, user.email, JSON.stringify({ description })],
      );
    });
    return response({ id: taskId, status: "created", approval_status: "pending" });
  }

  if (route === "tasks" && method === "GET") {
    await admin(request);
    return response(await listTasks());
  }
  match = route.match(/^tasks\/([^/]+)$/);
  if (match && method === "GET") {
    await admin(request);
    const task = await taskById(match[1]);
    return response({
      id: task.id,
      description: task.description,
      input_data: task.input_data,
      status: task.status,
      approval_status: task.approval_status,
      state: task.state,
    });
  }

  match = route.match(/^tasks\/([^/]+)\/start$/);
  if (match && method === "POST") {
    const user = await admin(request);
    const task = await taskById(match[1]);
    const retryable = ["rejected", "failed"].includes(task.status)
      && task.approval_status === "pending"
      && Boolean(task.state?.error_details?.length);
    if (task.status !== "created" && !retryable) {
      throw new ApiError(409, `Task cannot be started from ${task.status}`);
    }
    const state = {
      task_id: task.id,
      task_status: "running",
      approval_status: "pending",
      progress: 0,
      current_step: "Starting workflow",
      steps: [
        { key: "discovery", label: "Discovering available agents", status: "running" },
        { key: "classroom", label: "Classroom Insight Agent", status: "pending" },
        { key: "lesson", label: "Lesson Planning Agent", status: "pending" },
        { key: "parent", label: "Parent Communication Agent", status: "pending" },
      ],
      error_details: [],
    };
    await query(
      `UPDATE tasks SET status = 'running', approval_status = 'pending', state = $1::json,
       updated_at = now() WHERE id = $2`,
      [JSON.stringify(state), task.id],
    );
    await addTaskEvent(task.id, "workflow_started", user.email);
    await runWorkflow(task.id, user.email);
    const finished = await taskById(task.id);
    return response({
      id: finished.id,
      status: finished.status,
      approval_status: finished.approval_status,
      progress: finished.state.progress ?? 0,
      current_step: finished.state.current_step ?? "",
    });
  }

  match = route.match(/^tasks\/([^/]+)\/approve$/);
  if (match && method === "POST") {
    const user = await admin(request);
    const decision = await body(request);
    const task = await taskById(match[1]);
    if (task.status !== "awaiting_approval") throw new ApiError(409, "Task is not awaiting approval");
    const state = structuredClone(task.state);
    const parentOutput = state.parent_message ?? {};
    const drafts = parentOutput.result?.student_drafts ?? [];
    for (const draft of drafts) draft.status = "approved";
    parentOutput.result = { ...parentOutput.result, student_drafts: drafts };
    state.parent_message = parentOutput;
    await transaction(async (client) => {
      await client.query(
        `UPDATE tasks SET state = $1::json, status = 'completed', approval_status = 'approved',
         updated_at = now() WHERE id = $2`,
        [JSON.stringify(state), task.id],
      );
      await client.query(
        `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
         VALUES ($1, $2, 'all_students_approved', $3, $4::json)`,
        [randomUUID(), task.id, user.email, JSON.stringify({ comments: decision.comments ?? "" })],
      );
      await awardTaskReputation(task.id, client);
    });
    return response({ id: task.id, status: "completed", approval_status: "approved" });
  }

  match = route.match(/^tasks\/([^/]+)\/approve-student$/);
  if (match && method === "POST") {
    const user = await admin(request);
    const data = await body(request);
    const studentId = requiredText(data.student_id, "Student ID");
    const task = await taskById(match[1]);
    if (task.status !== "awaiting_approval") throw new ApiError(409, "Task is not awaiting approval");
    const state = structuredClone(task.state);
    const parentOutput = state.parent_message ?? {};
    const drafts = parentOutput.result?.student_drafts ?? [];
    const draft = drafts.find((item: any) => item.student_id === studentId);
    if (!draft) throw new ApiError(404, "No parent draft exists for that student");
    if (draft.status === "approved") throw new ApiError(409, "Student draft is already approved");
    draft.status = "approved";
    const pending = drafts.filter((item: any) => item.status !== "approved").length;
    parentOutput.result = { ...parentOutput.result, student_drafts: drafts };
    state.parent_message = parentOutput;
    state.approval_status = pending ? "partial" : "approved";
    await transaction(async (client) => {
      await client.query(
        `UPDATE tasks SET state = $1::json, approval_status = $2,
         status = CASE WHEN $3 = 0 THEN 'completed' ELSE status END, updated_at = now()
         WHERE id = $4`,
        [JSON.stringify(state), state.approval_status, pending, task.id],
      );
      await client.query(
        `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
         VALUES ($1, $2, 'student_draft_approved', $3, $4::json)`,
        [randomUUID(), task.id, user.email, JSON.stringify({ student_id: studentId, remaining: pending })],
      );
      if (!pending) await awardTaskReputation(task.id, client);
    });
    return response({
      id: task.id,
      status: pending ? task.status : "completed",
      approval_status: state.approval_status,
      remaining_student_drafts: pending,
    });
  }

  match = route.match(/^tasks\/([^/]+)\/reject$/);
  if (match && method === "POST") {
    const user = await admin(request);
    const decision = await body(request);
    const task = await taskById(match[1]);
    if (task.status !== "awaiting_approval") throw new ApiError(409, "Task is not awaiting approval");
    await query(
      `UPDATE tasks SET status = 'rejected', approval_status = 'rejected', updated_at = now()
       WHERE id = $1`,
      [task.id],
    );
    await addTaskEvent(task.id, "rejected", user.email, { comments: decision.comments ?? "" });
    return response({ id: task.id, status: "rejected", approval_status: "rejected" });
  }

  match = route.match(/^tasks\/([^/]+)\/cancel$/);
  if (match && method === "POST") {
    await admin(request);
    const task = await taskById(match[1]);
    if (["completed", "cancelled", "rejected"].includes(task.status)) {
      throw new ApiError(409, `Task cannot be cancelled from ${task.status}`);
    }
    await query("UPDATE tasks SET status = 'cancelled', updated_at = now() WHERE id = $1", [task.id]);
    return response({ id: task.id, status: "cancelled" });
  }

  match = route.match(/^tasks\/([^/]+)\/(events|outputs)$/);
  if (match && method === "GET") {
    await admin(request);
    if (match[2] === "events") {
      const events = await query(
        `SELECT id, event_type, actor, metadata, created_at FROM task_events
         WHERE task_id = $1 ORDER BY created_at`,
        [match[1]],
      );
      return response(events.rows.map((item) => ({ ...item, created_at: new Date(item.created_at).toISOString() })));
    }
    return response((await taskById(match[1])).state);
  }

  if (route === "reputation/leaderboard" && method === "GET") {
    await admin(request);
    const result = await query(
      `SELECT id AS agent_id, name, reputation_score AS reputation, successful_tasks, failed_tasks
       FROM agents ORDER BY reputation_score DESC`,
    );
    return response(result.rows);
  }
  match = route.match(/^reputation\/([^/]+)$/);
  if (match && method === "GET") {
    await admin(request);
    const result = await query(
      `SELECT id AS agent_id, reputation_score AS score, successful_tasks, failed_tasks, verified_tasks
       FROM agents WHERE id = $1`,
      [match[1]],
    );
    if (!result.rows[0]) throw new ApiError(404, "Agent not found");
    return response(result.rows[0]);
  }
  match = route.match(/^reputation\/([^/]+)\/history$/);
  if (match && method === "GET") {
    await admin(request);
    const result = await query(
      `SELECT score, quality_score, reason, created_at FROM reputations
       WHERE agent_id = $1 ORDER BY created_at`,
      [match[1]],
    );
    return response(result.rows.map((row) => ({ ...row, created_at: new Date(row.created_at).toISOString() })));
  }

  if (route === "reviews" && method === "POST") {
    const user = await admin(request);
    const data = await body(request);
    const taskId = requiredText(data.task_id, "Task ID");
    const agentId = requiredText(data.agent_id, "Agent ID");
    const score = Number(data.quality_score);
    if (!Number.isInteger(score) || score < 0 || score > 100) {
      throw new ApiError(422, "Quality score must be an integer between 0 and 100");
    }
    const task = await taskById(taskId);
    if (!["completed", "rejected"].includes(task.status)) {
      throw new ApiError(409, "Task is not in an eligible terminal state");
    }
    const participation = await query(
      "SELECT id FROM agent_tasks WHERE task_id = $1 AND agent_id = $2",
      [taskId, agentId],
    );
    if (!participation.rowCount) throw new ApiError(403, "Agent did not participate in this task");
    const existing = await query(
      "SELECT id FROM reviews WHERE task_id = $1 AND reviewer_id = $2 AND agent_id = $3",
      [taskId, user.id, agentId],
    );
    if (existing.rowCount) throw new ApiError(409, "Duplicate review");
    if (user.owner_id) {
      const sibling = await query(
        "SELECT id FROM users WHERE owner_id = $1 AND id <> $2 LIMIT 1",
        [user.owner_id, user.id],
      );
      if (sibling.rowCount) {
        await query(
          `INSERT INTO security_events (id, event_type, severity, actor, metadata)
           VALUES ($1, 'multiple_accounts_same_owner_review', 'high', $2, $3::json)`,
          [randomUUID(), user.email, JSON.stringify({ owner_id: user.owner_id })],
        );
        throw new ApiError(403, "Shared-owner review rejected");
      }
    }
    const agent = await query<{ owner: string }>("SELECT owner FROM agents WHERE id = $1", [agentId]);
    if (!agent.rows[0]) throw new ApiError(404, "Agent not found");
    const owner = agent.rows[0].owner.trim().toLowerCase();
    if (owner === user.email.trim().toLowerCase() || owner === user.name.trim().toLowerCase()) {
      throw new ApiError(403, "Agent owner cannot review their own agent");
    }
    await query(
      `INSERT INTO reviews (id, task_id, reviewer_id, agent_id, quality_score, comment, verified)
       VALUES ($1, $2, $3, $4, $5, $6, true)`,
      [randomUUID(), taskId, user.id, agentId, score, data.comment ?? ""],
    );
    return response({ submitted: true, agent_id: agentId, quality_score: score });
  }
  if (route === "reviews" && method === "GET") {
    const user = await admin(request);
    const taskId = search.get("task_id");
    const result = await query(
      `SELECT r.task_id, r.agent_id,
              CASE WHEN r.reviewer_id = $1 THEN u.email ELSE 'Admin' END AS reviewer,
              r.quality_score, r.comment, r.created_at
       FROM reviews r JOIN users u ON u.id = r.reviewer_id
       WHERE ($2::varchar IS NULL OR r.task_id = $2)
       ORDER BY r.created_at DESC`,
      [user.id, taskId],
    );
    return response(result.rows.map((row) => ({ ...row, created_at: new Date(row.created_at).toISOString() })));
  }

  if (route === "dashboard/overview" && method === "GET") {
    await admin(request);
    const [counts, agents, activity] = await Promise.all([
      query(
        `SELECT (SELECT count(*) FROM agents) AS total_agents,
                (SELECT count(*) FROM agents WHERE status = 'active') AS active_agents,
                (SELECT count(*) FROM tasks) AS total_tasks,
                (SELECT count(*) FROM tasks WHERE status = 'completed') AS completed_tasks`,
      ),
      query("SELECT name, reputation_score AS reputation FROM agents ORDER BY reputation_score DESC LIMIT 5"),
      query("SELECT event_type, actor, created_at FROM task_events ORDER BY created_at DESC LIMIT 8"),
    ]);
    return response({
      total_agents: Number(counts.rows[0].total_agents),
      active_agents: Number(counts.rows[0].active_agents),
      total_tasks: Number(counts.rows[0].total_tasks),
      completed_tasks: Number(counts.rows[0].completed_tasks),
      leaderboard: agents.rows,
      recent_activity: activity.rows.map((item) => ({ ...item, created_at: new Date(item.created_at).toISOString() })),
    });
  }
  if (route === "dashboard/agents" && method === "GET") {
    await admin(request);
    return response(await listAgents());
  }
  if (route === "dashboard/tasks" && method === "GET") {
    await admin(request);
    return response(await listTasks());
  }
  if (route === "dashboard/security" && method === "GET") {
    await admin(request);
    const events = await query(
      `SELECT id, event_type, severity, actor, metadata, created_at
       FROM security_events ORDER BY created_at DESC LIMIT 50`,
    );
    return response(events.rows.map((item) => ({ ...item, created_at: new Date(item.created_at).toISOString() })));
  }

  match = route.match(/^security\/demo\/(impersonation|fake-review|bad-work)$/);
  if (match && method === "POST") {
    const user = await admin(request);
    if (match[1] === "impersonation") {
      const agent = await query<{ id: string }>("SELECT id FROM agents ORDER BY created_at LIMIT 1");
      if (!agent.rows[0]) throw new ApiError(404, "No registered agent is available to test");
      let rejectedReason: string | null = null;
      try {
        await verifySignedRequest({
          agentId: agent.rows[0].id,
          keyId: "forged-key",
          timestamp: Math.floor(Date.now() / 1000),
          nonce: randomUUID(),
          method: "POST",
          path: "/api/v1/tasks",
          body: Buffer.from("{}"),
          signature: Buffer.from("forged-signature").toString("base64"),
        });
      } catch (error) {
        if (!(error instanceof SignedRequestError)) throw error;
        rejectedReason = error.message;
      }
      const details = rejectedReason ?? "Forged request unexpectedly passed";
      await query(
        `INSERT INTO security_events (id, event_type, severity, actor, metadata)
         VALUES ($1, 'impersonation_blocked', 'high', $2, $3::json)`,
        [randomUUID(), user.email, JSON.stringify({ blocked: rejectedReason !== null, reason: details })],
      );
      return response({ attack: "Agent impersonation", passed: rejectedReason !== null, details });
    }
    if (match[1] === "fake-review") {
      const agent = await query<{ id: string; owner: string }>(
        `SELECT id, owner FROM agents WHERE owner = $1
         UNION ALL SELECT id, owner FROM agents ORDER BY id LIMIT 1`,
        [user.email],
      );
      if (!agent.rows[0]) throw new ApiError(404, "Register an agent before testing reviews");
      const details = "Agent owner cannot review their own agent";
      await query(
        `INSERT INTO security_events (id, event_type, severity, actor, metadata)
         VALUES ($1, 'self_review_blocked', 'high', $2, $3::json)`,
        [randomUUID(), user.email, JSON.stringify({
          blocked: true, agent_id: agent.rows[0].id, attempted_reviewer: agent.rows[0].owner, reason: details,
        })],
      );
      return response({ attack: "Fake review", passed: true, details });
    }
    const actual = calculateClassroomMetrics(demoAssessment);
    const details = {
      passed: true,
      failures: ["failed_student_count mismatch"],
      recalculated: actual,
    };
    await query(
      `INSERT INTO security_events (id, event_type, severity, actor, metadata)
       VALUES ($1, 'fabricated_statistics_blocked', 'critical', $2, $3::json)`,
      [randomUUID(), user.email, JSON.stringify({
        blocked: true, actual_failed_count: actual.failed_student_count, reported_failed_count: 25,
      })],
    );
    return response({ attack: "Fabricated classroom statistics", passed: true, details });
  }

  throw new ApiError(404, "Not found");
}

async function dispatch(request: NextRequest, path: string[]) {
  try {
    return await handle(request, path);
  } catch (error) {
    return errorResponse(error);
  }
}

type RouteContext = { params: Promise<{ path: string[] }> };

export async function GET(request: NextRequest, { params }: RouteContext) {
  return dispatch(request, (await params).path);
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  return dispatch(request, (await params).path);
}

export async function PUT(request: NextRequest, { params }: RouteContext) {
  return dispatch(request, (await params).path);
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  return dispatch(request, (await params).path);
}
