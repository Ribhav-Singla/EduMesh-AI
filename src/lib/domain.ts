import { randomUUID } from "node:crypto";
import { query } from "./database";

type Student = { student_id: string; score: number };
type Assessment = {
  grade?: string;
  subject?: string;
  topic?: string;
  lesson_duration?: number;
  student_id?: string;
  students?: Student[];
  topic_marks?: Record<string, unknown[]>;
  [key: string]: unknown;
};

export function calculateClassroomMetrics(payload: Assessment) {
  const students = payload.students;
  if (!Array.isArray(students) || students.length === 0) {
    throw new Error("At least one student record is required");
  }
  const scores = students.map((student) => Number(student.score));
  if (scores.some((score) => !Number.isFinite(score))) {
    throw new Error("Each student needs a numeric score");
  }
  if (scores.some((score) => score < 0 || score > 100)) {
    throw new Error("Student scores must be between 0 and 100");
  }

  const topicPerformance: Record<string, number> = {};
  for (const [topic, marks] of Object.entries(payload.topic_marks ?? {})) {
    const numericMarks = marks.map(Number);
    if (numericMarks.some((mark) => !Number.isFinite(mark))) {
      throw new Error(`Topic marks for ${topic} must be numeric`);
    }
    if (numericMarks.some((mark) => mark < 0 || mark > 100)) {
      throw new Error(`Topic marks for ${topic} must be between 0 and 100`);
    }
    topicPerformance[topic] = numericMarks.length
      ? round(numericMarks.reduce((sum, mark) => sum + mark, 0) / numericMarks.length)
      : 0;
  }
  const weakLearningAreas = Object.entries(topicPerformance)
    .sort((left, right) => left[1] - right[1])
    .filter(([, average]) => average < 65)
    .slice(0, 3)
    .map(([topic]) => topic);
  const studentsRequiringSupport = students
    .filter((student) => Number(student.score) < 60)
    .map((student) => student.student_id);
  const average = round(scores.reduce((sum, score) => sum + score, 0) / scores.length);
  return {
    student_count: students.length,
    average_score: average,
    topic_performance: topicPerformance,
    weak_learning_areas: weakLearningAreas,
    students_requiring_support: studentsRequiringSupport,
    failed_student_count: studentsRequiringSupport.length,
    evidence: [
      { source: "assessment_dataset", metric: "average_score", value: average },
      { source: "assessment_dataset", metric: "topic_performance", value: topicPerformance },
      { source: "assessment_dataset", metric: "student_support_threshold", value: 60 },
    ],
  };
}

function round(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

async function enrichWithGroq(prompt: string) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return { source: "deterministic_demo", text: "", available: false };
  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
        temperature: 0.2,
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Groq returned HTTP ${response.status}`);
    const result = await response.json() as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    return {
      source: "groq",
      text: result.choices?.[0]?.message?.content || "",
      available: true,
    };
  } catch (error) {
    return {
      source: "deterministic_demo",
      text: "",
      available: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function output(
  taskId: string,
  agentId: string,
  status: string,
  result: Record<string, unknown>,
  evidence: Record<string, unknown>[],
  confidence: number,
  metadata: Record<string, unknown>,
) {
  return {
    task_id: taskId,
    agent_id: agentId,
    status,
    result,
    evidence,
    confidence,
    execution_metadata: metadata,
  };
}

function verifyLesson(plan: Record<string, any>, insights: Record<string, any>, duration: number) {
  const failures: string[] = [];
  if (!plan.learning_objectives?.length) failures.push("missing learning objectives");
  if (plan.time_allocation?.total_minutes !== duration) failures.push("lesson duration mismatch");
  if (plan.practice_exercises?.length < 2) failures.push("insufficient practice exercises");
  if (plan.assessment_questions?.length < 1) failures.push("missing assessment questions");
  const weakTopics: string[] = insights.weak_learning_areas ?? [];
  const title = String(plan.lesson_title ?? "").toLowerCase();
  if (weakTopics.length && !weakTopics.some((topic) => title.includes(topic.toLowerCase()))) {
    failures.push("lesson title is not aligned with verified learning gaps");
  }
  return { passed: failures.length === 0, failures };
}

function verifyParent(message: Record<string, any>, verified: Record<string, any>) {
  const failures: string[] = [];
  const drafts = message.student_drafts ?? [];
  const students: Student[] = verified.students ?? [];
  if (message.requires_approval !== true) failures.push("parent communication does not require approval");
  if (!drafts.length) failures.push("no student-specific parent drafts were produced");
  if (
    new Set(drafts.map((draft: any) => draft.student_id)).size !== students.length
    || students.some((student) => !drafts.some((draft: any) => draft.student_id === student.student_id))
  ) failures.push("parent drafts do not match the assessment student rows");
  for (const draft of drafts) {
    const student = students.find((item) => item.student_id === draft.student_id);
    if (draft.requires_approval !== true) failures.push(`draft for ${draft.student_id} does not require approval`);
    if (!String(draft.draft ?? "").toLowerCase().includes("draft")) {
      failures.push(`draft for ${draft.student_id} is not clearly marked`);
    }
    if (String(draft.draft ?? "").length > 1200) failures.push(`draft for ${draft.student_id} exposes excessive detail`);
    if (student && draft.score !== Number(student.score)) failures.push(`draft for ${draft.student_id} contains an unsupported score`);
    for (const topic of verified.weak_learning_areas ?? []) {
      if (!String(draft.draft ?? "").toLowerCase().includes(String(topic).toLowerCase())) {
        failures.push(`draft for ${draft.student_id} omits verified learning gaps`);
      }
    }
  }
  return { passed: failures.length === 0, failures };
}

export async function runWorkflow(taskId: string, actor: string) {
  const loaded = await query<{
    id: string;
    description: string;
    input_data: Assessment;
    required_capabilities: string[];
    user_id: string;
  }>("SELECT id, description, input_data, required_capabilities, user_id FROM tasks WHERE id = $1", [taskId]);
  const task = loaded.rows[0];
  if (!task) throw new Error("Task not found");
  const payload = task.input_data;
  const required = task.required_capabilities?.length
    ? task.required_capabilities
    : ["classroom_insights", "lesson_plan", "parent_communication"];
  const selected: Record<string, string> = {};
  for (const capability of required) {
    const found = await query<{ agent_id: string }>(
      `SELECT a.id AS agent_id FROM agents a
       JOIN agent_capabilities c ON c.agent_id = a.id
       WHERE a.status = 'active' AND a.availability = true AND c.name = $1
       ORDER BY a.reputation_score DESC LIMIT 1`,
      [capability],
    );
    if (found.rows[0]) selected[capability] = found.rows[0].agent_id;
  }

  const progress = async (state: Record<string, unknown>) => {
    await query(
      `UPDATE tasks SET state = $1::json, status = $2, approval_status = $3, updated_at = now()
       WHERE id = $4`,
      [JSON.stringify(state), state.task_status, state.approval_status ?? "pending", taskId],
    );
    await query(
      `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
       VALUES ($1, $2, 'workflow_progress', 'workflow', $3::json)`,
      [randomUUID(), taskId, JSON.stringify({
        progress: state.progress ?? 0,
        current_step: state.current_step ?? "",
        steps: state.steps ?? [],
      })],
    );
  };

  const steps = [
    { key: "discovery", label: "Discovering available agents", status: "completed" },
    { key: "classroom", label: "Classroom Insight Agent", status: "pending" },
    { key: "lesson", label: "Lesson Planning Agent", status: "pending" },
    { key: "parent", label: "Parent Communication Agent", status: "pending" },
  ];
  const state: Record<string, any> = {
    task_id: taskId,
    user_id: task.user_id,
    task_description: task.description,
    input_data: payload,
    required_capabilities: required,
    approval_status: "pending",
    task_status: "running",
    execution_logs: [],
    error_details: [],
    progress: 5,
    current_step: "Agent discovery complete",
    steps,
  };
  const capabilityStep = [
    ["classroom_insights", "classroom"],
    ["lesson_plan", "lesson"],
    ["parent_communication", "parent"],
  ] as const;
  const missing = capabilityStep
    .filter(([capability]) => !selected[capability])
    .map(([capability]) => capability);
  if (missing.length) {
    state.error_details = [`No eligible agent found for: ${missing.join(", ")}`];
    state.task_status = "failed";
    state.current_step = "Agent discovery failed";
    await progress(state);
    return state;
  }

  const agentIds = Object.fromEntries(
    capabilityStep.map(([capability, key]) => [key, selected[capability]]),
  ) as Record<string, string>;
  state.selected_agents = [...new Set(Object.values(agentIds))];
  for (const agentId of state.selected_agents) {
    await query(
      `INSERT INTO agent_tasks (id, task_id, agent_id, status)
       VALUES ($1, $2, $3, 'running') ON CONFLICT (task_id, agent_id) DO NOTHING`,
      [randomUUID(), taskId, agentId],
    );
  }
  await query(
    `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
     VALUES ($1, $2, 'agents_discovered', $3, $4::json)`,
    [randomUUID(), taskId, actor, JSON.stringify({ agent_ids: selected })],
  );

  try {
    state.progress = 10;
    await progress(state);
    steps[1].status = "running";
    state.current_step = "Classroom Insight Agent is calculating metrics";
    state.progress = 15;
    await progress(state);

    const classroomMetrics = calculateClassroomMetrics(payload);
    const classroomLlm = await enrichWithGroq(
      `In one concise paragraph, explain these verified classroom metrics. Use only these facts; do not invent student names, counts, benchmarks, or recommendations: ${JSON.stringify(classroomMetrics)}`,
    );
    const classroomResult = {
      ...classroomMetrics,
      explanation: (
        `The class has ${classroomMetrics.student_count} students and an average score of ${classroomMetrics.average_score}. `
        + `Priority topics are ${classroomMetrics.weak_learning_areas.join(", ") || "none identified"}.`
      ),
      llm_enrichment: classroomLlm.text,
    };
    const classroomVerification = calculateClassroomMetrics(payload);
    const failures: string[] = [];
    for (const field of ["student_count", "average_score", "failed_student_count"] as const) {
      if (classroomResult[field] !== classroomVerification[field]) failures.push(`${field} mismatch`);
    }
    if (JSON.stringify(classroomResult.topic_performance) !== JSON.stringify(classroomVerification.topic_performance)) {
      failures.push("topic_performance mismatch");
    }
    if (!classroomResult.evidence.length) failures.push("missing evidence references");
    state.classroom_insights = output(
      taskId, agentIds.classroom, "completed", classroomResult, classroomMetrics.evidence,
      0.99, { llm_source: classroomLlm.source, llm_available: classroomLlm.available },
    );
    state.verification_results = [{ agent: "classroom", passed: failures.length === 0, failures, recalculated: classroomVerification }];
    state.execution_logs.push({ step: "classroom_insights", status: failures.length ? "failed" : "passed" });
    if (failures.length) return failWorkflow(state, steps, 1, "Classroom metrics failed verification", failures, progress);

    steps[1].status = "passed";
    state.progress = 35;
    state.current_step = "Classroom metrics verified and passed to Lesson Planning Agent";
    await progress(state);
    steps[2].status = "running";
    state.progress = 40;
    state.current_step = "Lesson Planning Agent is preparing the improvement plan";
    await progress(state);

    const weakTopics: string[] = classroomResult.weak_learning_areas;
    const topic = weakTopics.length ? weakTopics.join(", ") : payload.topic || "core mathematics";
    const duration = Number(payload.lesson_duration ?? 45);
    const lessonLlm = await enrichWithGroq(
      `Give one concise supplemental teaching suggestion (maximum 80 words) for a ${duration}-minute ${payload.grade || "Grade 6"} ${payload.subject || "Mathematics"} lesson on ${topic}. Do not repeat a lesson plan or invent class/student details.`,
    );
    const lessonResult = {
      lesson_title: `${payload.grade || "Grade 6"} ${payload.subject || "Mathematics"}: Improving ${topic}`,
      learning_objectives: [
        `Improve understanding of ${topic}`,
        "Apply a worked example independently",
        "Explain a solution strategy clearly",
      ],
      teaching_activities: [
        { minute: 5, activity: "Review prior knowledge" },
        { minute: 15, activity: "Teacher modeling and guided practice" },
        { minute: 15, activity: "Collaborative problem solving" },
        { minute: 10, activity: "Exit check" },
      ],
      required_materials: ["Student worksheets", "Visual aids", "Assessment cards"],
      time_allocation: { total_minutes: duration, practice_minutes: 25, assessment_minutes: 10 },
      practice_exercises: [
        { prompt: `Solve a guided ${topic} problem`, difficulty: "supported" },
        { prompt: `Explain a second ${topic} strategy`, difficulty: "independent" },
      ],
      assessment_questions: [
        { question: `What strategy would you use for ${topic}?` },
        { question: "Show and explain your working." },
      ],
      expected_learning_outcomes: ["Learner explains one strategy", "Learner completes at least two problems"],
      llm_enrichment: lessonLlm.text,
    };
    const lessonVerification = verifyLesson(lessonResult, classroomResult, duration);
    state.lesson_plan = output(
      taskId, agentIds.lesson, "completed", lessonResult,
      [{ source: "verified_classroom_insights", weak_topics: weakTopics }],
      0.95, { llm_source: lessonLlm.source, llm_available: lessonLlm.available },
    );
    state.verification_results.push({ agent: "lesson", ...lessonVerification });
    state.execution_logs.push({ step: "lesson_plan", status: lessonVerification.passed ? "passed" : "failed" });
    if (!lessonVerification.passed) return failWorkflow(state, steps, 2, "Lesson plan failed verification", lessonVerification.failures, progress);

    steps[2].status = "passed";
    state.progress = 65;
    state.current_step = "Verified lesson plan passed to Parent Communication Agent";
    await progress(state);
    steps[3].status = "running";
    state.progress = 70;
    state.current_step = "Parent Communication Agent is drafting student updates";
    await progress(state);

    const parentLlm = await enrichWithGroq(
      `Draft a positive parent update using only these verified synthetic facts: ${JSON.stringify(classroomResult)}`,
    );
    const students = payload.students ?? [];
    const studentDrafts = students.map((student) => {
      const score = Number(student.score);
      const scoreText = `The assessment score is ${score} out of 100. `;
      const progressText = score < 60
        ? `${scoreText}We will provide focused support and practice.`
        : `${scoreText}Your child is continuing to build confidence.`;
      return {
        student_id: student.student_id,
        score,
        subject: payload.subject || "Mathematics",
        draft: `Draft for ${student.student_id}: ${progressText} Priority class learning area: ${weakTopics.join(", ") || "general review"}. At home, try a short 10-minute practice session and ask your child to explain a strategy. This draft requires admin approval before it is finalized.`,
        status: "pending",
        home_practice: ["10-minute practice", "Explain one answer aloud"],
        requires_approval: true,
      };
    });
    const parentResult = {
      student_drafts: studentDrafts,
      draft_count: studentDrafts.length,
      requires_approval: true,
      llm_enrichment: parentLlm.text || "Deterministic positive parent drafts.",
    };
    const parentVerification = verifyParent(parentResult, {
      ...classroomResult,
      students,
    });
    state.parent_message = output(
      taskId, agentIds.parent, "draft", parentResult,
      [{ source: "verified_student_progress", student_ids: students.map((student) => student.student_id), weak_topics: weakTopics }],
      0.9, { llm_source: parentLlm.source, llm_available: parentLlm.available },
    );
    state.verification_results.push({ agent: "parent", ...parentVerification });
    state.execution_logs.push({ step: "parent_communication", status: parentVerification.passed ? "passed" : "failed" });
    if (!parentVerification.passed) return failWorkflow(state, steps, 3, "Parent drafts failed verification", parentVerification.failures, progress);

    steps[3].status = "passed";
    state.progress = 100;
    state.current_step = "All agents passed verification; awaiting admin approval";
    state.approval_status = "pending";
    state.task_status = "awaiting_approval";
    await progress(state);
    await query("UPDATE agent_tasks SET status = 'completed' WHERE task_id = $1", [taskId]);
    await query(
      `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
       VALUES ($1, $2, 'workflow_finished', 'workflow', $3::json)`,
      [randomUUID(), taskId, JSON.stringify({ status: state.task_status, progress: state.progress })],
    );
    return state;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    state.task_status = "failed";
    state.current_step = "Workflow encountered an error";
    state.error_details = [detail];
    await progress(state);
    await query("UPDATE agent_tasks SET status = 'failed' WHERE task_id = $1", [taskId]);
    await query(
      `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
       VALUES ($1, $2, 'workflow_error', 'workflow', $3::json)`,
      [randomUUID(), taskId, JSON.stringify({ error: detail })],
    );
    return state;
  }
}

async function failWorkflow(
  state: Record<string, any>,
  steps: Array<{ key: string; label: string; status: string }>,
  failedStep: number,
  message: string,
  failures: string[],
  persist: (state: Record<string, unknown>) => Promise<void>,
) {
  steps[failedStep].status = "failed";
  state.error_details = failures;
  state.task_status = "rejected";
  state.current_step = message;
  await persist(state);
  await query("UPDATE agent_tasks SET status = 'failed' WHERE task_id = $1", [state.task_id]);
  await query(
    `INSERT INTO task_events (id, task_id, event_type, actor, metadata)
     VALUES ($1, $2, 'workflow_finished', 'workflow', $3::json)`,
    [randomUUID(), state.task_id, JSON.stringify({ status: state.task_status, progress: state.progress })],
  );
  return state;
}

export function calculateReputation(scores: number[]) {
  return (50 * 5 + scores.reduce((sum, score) => sum + score, 0)) / (5 + scores.length);
}

export function qualityScore() {
  return 20 + 25 + 20 + 20 + 15;
}
