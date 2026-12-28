import argon2 from "argon2";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

const demoData = {
  grade: "Grade 6",
  subject: "Mathematics",
  topic: "Fractions",
  lesson_duration: 45,
  student_id: "STU-DEMO-001",
  students: [
    82, 76, 68, 91, 55, 48, 73, 88, 64, 59, 71, 84,
    52, 67, 79, 45, 62, 74, 86, 57, 69, 81, 49, 77,
  ].map((score, index) => ({
    student_id: `STU-DEMO-${String(index + 1).padStart(3, "0")}`,
    score,
  })),
  topic_marks: {
    Fractions: [72, 68, 61, 58, 55, 74, 70, 63],
    Decimals: [88, 81, 76, 79, 84, 90, 73, 82],
    Ratio: [56, 61, 48, 52, 65, 58, 54, 60],
  },
};

const agentSpecs = [
  {
    name: "Classroom Insight Agent",
    description: "Calculates verified assessment metrics.",
    capabilities: [
      ["classroom_insights", "Analyse classroom assessment data."],
      ["assessment_analysis", "Calculate topic-level performance."],
    ],
    permissions: ["classroom:read"],
  },
  {
    name: "Personalized Lesson Planning Agent",
    description: "Creates verified lesson plans.",
    capabilities: [
      ["lesson_plan", "Generate a personalized lesson plan."],
      ["activity_generation", "Generate differentiated activities."],
    ],
    permissions: ["lesson:write"],
  },
  {
    name: "Parent Communication Agent",
    description: "Drafts approved parent communication.",
    capabilities: [
      ["parent_communication", "Draft parent progress communication."],
      ["student_progress", "Consume verified student progress."],
    ],
    permissions: ["student:read", "communication:draft"],
  },
];

const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS users (
    id varchar(36) PRIMARY KEY, email varchar(255) UNIQUE NOT NULL, name varchar(255) NOT NULL,
    password_hash varchar(255) NOT NULL, role varchar(32) NOT NULL DEFAULT 'admin',
    owner_id varchar(36), created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS agents (
    id varchar(36) PRIMARY KEY, name varchar(255) UNIQUE NOT NULL, description text NOT NULL,
    owner varchar(255) NOT NULL, version varchar(32) NOT NULL DEFAULT '1.0',
    status varchar(32) NOT NULL DEFAULT 'active', availability boolean NOT NULL DEFAULT true,
    input_schema json NOT NULL DEFAULT '{}'::json, output_schema json NOT NULL DEFAULT '{}'::json,
    reputation_score double precision NOT NULL DEFAULT 50, successful_tasks integer NOT NULL DEFAULT 0,
    failed_tasks integer NOT NULL DEFAULT 0, verified_tasks integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS agent_capabilities (
    id varchar(36) PRIMARY KEY, agent_id varchar(36) NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    name varchar(255) NOT NULL, description text NOT NULL, "schema" json NOT NULL DEFAULT '{}'::json,
    CONSTRAINT uq_agent_capability UNIQUE(agent_id, name)
  )`,
  `CREATE TABLE IF NOT EXISTS agent_permissions (
    id varchar(36) PRIMARY KEY, agent_id varchar(36) NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    permission varchar(255) NOT NULL, CONSTRAINT uq_agent_permission UNIQUE(agent_id, permission)
  )`,
  `CREATE TABLE IF NOT EXISTS agent_keys (
    id varchar(36) PRIMARY KEY, agent_id varchar(36) NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    key_id varchar(255) UNIQUE NOT NULL, public_key text NOT NULL, status varchar(32) NOT NULL DEFAULT 'active'
  )`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id varchar(36) PRIMARY KEY, user_id varchar(36) NOT NULL REFERENCES users(id),
    description text NOT NULL, input_data json NOT NULL, required_capabilities json NOT NULL,
    status varchar(32) NOT NULL DEFAULT 'created', approval_status varchar(32) NOT NULL DEFAULT 'pending',
    state json NOT NULL DEFAULT '{}'::json, created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS assessment_datasets (
    id varchar(64) PRIMARY KEY, name varchar(255) NOT NULL, data json NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS agent_tasks (
    id varchar(36) PRIMARY KEY, task_id varchar(36) NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    agent_id varchar(36) NOT NULL REFERENCES agents(id), status varchar(32) NOT NULL DEFAULT 'selected',
    output json NOT NULL DEFAULT '{}'::json, evidence json NOT NULL DEFAULT '[]'::json,
    CONSTRAINT uq_task_agent UNIQUE(task_id, agent_id)
  )`,
  `CREATE TABLE IF NOT EXISTS task_events (
    id varchar(36) PRIMARY KEY, task_id varchar(36) NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    event_type varchar(255) NOT NULL, actor varchar(255) NOT NULL,
    metadata json NOT NULL DEFAULT '{}'::json, created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS reputations (
    id varchar(36) PRIMARY KEY, agent_id varchar(36) NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    task_id varchar(36) REFERENCES tasks(id), score double precision NOT NULL,
    quality_score double precision, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS reviews (
    id varchar(36) PRIMARY KEY, task_id varchar(36) NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    reviewer_id varchar(36) NOT NULL REFERENCES users(id), agent_id varchar(36) NOT NULL REFERENCES agents(id),
    quality_score integer NOT NULL, comment text NOT NULL, verified boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_review UNIQUE(task_id, reviewer_id, agent_id)
  )`,
  `CREATE TABLE IF NOT EXISTS security_events (
    id varchar(36) PRIMARY KEY, event_type varchar(255) NOT NULL, severity varchar(32) NOT NULL DEFAULT 'medium',
    actor varchar(255) NOT NULL, metadata json NOT NULL DEFAULT '{}'::json,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  "ALTER TABLE users ALTER COLUMN role SET DEFAULT 'admin'",
  "ALTER TABLE users ALTER COLUMN created_at SET DEFAULT now()",
  "ALTER TABLE agents ALTER COLUMN version SET DEFAULT '1.0'",
  "ALTER TABLE agents ALTER COLUMN status SET DEFAULT 'active'",
  "ALTER TABLE agents ALTER COLUMN availability SET DEFAULT true",
  "ALTER TABLE agents ALTER COLUMN input_schema SET DEFAULT '{}'::json",
  "ALTER TABLE agents ALTER COLUMN output_schema SET DEFAULT '{}'::json",
  "ALTER TABLE agents ALTER COLUMN reputation_score SET DEFAULT 50",
  "ALTER TABLE agents ALTER COLUMN successful_tasks SET DEFAULT 0",
  "ALTER TABLE agents ALTER COLUMN failed_tasks SET DEFAULT 0",
  "ALTER TABLE agents ALTER COLUMN verified_tasks SET DEFAULT 0",
  "ALTER TABLE agents ALTER COLUMN created_at SET DEFAULT now()",
  "ALTER TABLE agent_capabilities ALTER COLUMN \"schema\" SET DEFAULT '{}'::json",
  "ALTER TABLE agent_keys ALTER COLUMN status SET DEFAULT 'active'",
  "ALTER TABLE tasks ALTER COLUMN status SET DEFAULT 'created'",
  "ALTER TABLE tasks ALTER COLUMN approval_status SET DEFAULT 'pending'",
  "ALTER TABLE tasks ALTER COLUMN state SET DEFAULT '{}'::json",
  "ALTER TABLE tasks ALTER COLUMN created_at SET DEFAULT now()",
  "ALTER TABLE tasks ALTER COLUMN updated_at SET DEFAULT now()",
  "ALTER TABLE assessment_datasets ALTER COLUMN updated_at SET DEFAULT now()",
  "ALTER TABLE agent_tasks ALTER COLUMN status SET DEFAULT 'selected'",
  "ALTER TABLE agent_tasks ALTER COLUMN output SET DEFAULT '{}'::json",
  "ALTER TABLE agent_tasks ALTER COLUMN evidence SET DEFAULT '[]'::json",
  "ALTER TABLE task_events ALTER COLUMN metadata SET DEFAULT '{}'::json",
  "ALTER TABLE task_events ALTER COLUMN created_at SET DEFAULT now()",
  "ALTER TABLE reputations ALTER COLUMN created_at SET DEFAULT now()",
  "ALTER TABLE reviews ALTER COLUMN verified SET DEFAULT false",
  "ALTER TABLE reviews ALTER COLUMN created_at SET DEFAULT now()",
  "ALTER TABLE security_events ALTER COLUMN severity SET DEFAULT 'medium'",
  "ALTER TABLE security_events ALTER COLUMN metadata SET DEFAULT '{}'::json",
  "ALTER TABLE security_events ALTER COLUMN created_at SET DEFAULT now()",
];

function connectionString() {
  const configured = process.env.DATABASE_URL;
  if (!configured) {
    throw new Error("DATABASE_URL must point to a PostgreSQL database.");
  }
  return configured
    .replace(/^postgresql\+asyncpg:\/\//, "postgresql://")
    .replace(/^postgres:\/\//, "postgresql://")
    .replace(/([?&])ssl=require(?=&|$)/, "$1sslmode=verify-full")
    .replace(/([?&])sslmode=require(?=&|$)/, "$1sslmode=verify-full");
}

let pool: Pool | undefined;

function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: connectionString(),
      max: 1,
    });
  }
  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values: unknown[] = [],
) {
  await initializeDatabase();
  return getPool().query<T>(text, values);
}

export async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
  await initializeDatabase();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

let initialization: Promise<void> | undefined;

export function initializeDatabase() {
  if (!initialization) {
    initialization = initialize().catch((error: unknown) => {
      initialization = undefined;
      throw error;
    });
  }
  return initialization;
}

async function initialize() {
  const db = getPool();
  for (const statement of schemaStatements) {
    await db.query(statement);
  }
  await seedDemo(db);
}

async function seedDemo(db: Pool) {
  const adminEmail = (process.env.ADMIN_EMAIL || "admin@edumesh.local").toLowerCase();
  const configuredAdminPassword = process.env.ADMIN_PASSWORD;
  const adminPassword = configuredAdminPassword || (
    process.env.NODE_ENV === "production" ? "" : "Admin123!"
  );
  const userCount = await db.query<{ count: string }>("SELECT count(*) FROM users");
  if (Number(userCount.rows[0].count) === 0) {
    if (!adminPassword) {
      throw new Error("Set ADMIN_PASSWORD before the first production deployment.");
    }
    await db.query(
      `INSERT INTO users (id, email, name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'admin')`,
      [randomUUID(), adminEmail, "EduMesh Admin", await argon2.hash(adminPassword)],
    );
  } else if (configuredAdminPassword) {
    const existingAdmin = await db.query<{ id: string; password_hash: string }>(
      "SELECT id, password_hash FROM users WHERE email = $1 AND role = 'admin'",
      [adminEmail],
    );
    if (
      existingAdmin.rows[0]
      && !(await argon2.verify(existingAdmin.rows[0].password_hash, configuredAdminPassword))
    ) {
      await db.query("UPDATE users SET password_hash = $1 WHERE id = $2", [
        await argon2.hash(configuredAdminPassword),
        existingAdmin.rows[0].id,
      ]);
    }
  }

  await db.query(
    `INSERT INTO assessment_datasets (id, name, data, updated_at)
     VALUES ('grade6-mathematics', 'Grade 6 Mathematics', $1::json, now())
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(demoData)],
  );

  for (const spec of agentSpecs) {
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO agents (id, name, description, owner, input_schema, output_schema)
       VALUES ($1, $2, $3, 'EduMesh Network', '{"type":"object"}', '{"type":"object"}')
       ON CONFLICT (name) DO UPDATE SET owner = 'EduMesh Network'
       RETURNING id`,
      [randomUUID(), spec.name, spec.description],
    );
    const agentId = inserted.rows[0].id;
    for (const [name, description] of spec.capabilities) {
      await db.query(
        `INSERT INTO agent_capabilities (id, agent_id, name, description, "schema")
         VALUES ($1, $2, $3, $4, '{"type":"object"}')
         ON CONFLICT (agent_id, name) DO NOTHING`,
        [randomUUID(), agentId, name, description],
      );
    }
    for (const permission of spec.permissions) {
      await db.query(
        `INSERT INTO agent_permissions (id, agent_id, permission)
         VALUES ($1, $2, $3) ON CONFLICT (agent_id, permission) DO NOTHING`,
        [randomUUID(), agentId, permission],
      );
    }
  }
}

export const demoAssessment = demoData;
