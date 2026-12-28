"use client";

import { useEffect, useState } from "react";

type Overview = {
  total_agents: number;
  active_agents: number;
  total_tasks: number;
  completed_tasks: number;
  leaderboard: Array<{ name: string; reputation: number }>;
  recent_activity: Array<{ event_type: string; actor: string; created_at: string }>;
};

type Agent = {
  id: string;
  name: string;
  description: string;
  owner: string;
  status: string;
  reputation: number;
  capabilities?: string[];
};

type StudentScore = { student_id: string; score: number };
type AssessmentData = {
  grade: string;
  subject: string;
  topic: string;
  lesson_duration: number;
  student_id?: string;
  students: StudentScore[];
  topic_marks: Record<string, number[]>;
};

type Page = "Overview" | "Agents" | "Tasks" | "Trust" | "Security";

const API = "";

async function api(path: string, options?: RequestInit) {
  const token = localStorage.getItem("edumesh_token");
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options?.headers,
    },
  });
  if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
  return response.json();
}

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState("admin@edumesh.local");
  const [password, setPassword] = useState("Admin123!");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [security, setSecurity] = useState<any[]>([]);
  const [page, setPage] = useState<Page>("Overview");
  const [role, setRole] = useState("");
  const [leaderboard, setLeaderboard] = useState<any[]>([]);
  const [reviews, setReviews] = useState<any[]>([]);
  const [selectedTask, setSelectedTask] = useState<any | null>(null);
  const [reviewTask, setReviewTask] = useState<any | null>(null);
  const [reviewTaskId, setReviewTaskId] = useState("");
  const [reviewAgentId, setReviewAgentId] = useState("");
  const [reviewScore, setReviewScore] = useState(80);
  const [reviewComment, setReviewComment] = useState("");
  const [securityMessage, setSecurityMessage] = useState("");
  const [taskDescription, setTaskDescription] = useState(
    "Analyze Grade 6 Mathematics results, prepare an improvement lesson, and draft a parent update.",
  );
  const [assessmentData, setAssessmentData] = useState<AssessmentData | null>(null);
  const [assessmentSaved, setAssessmentSaved] = useState(true);
  const [agentName, setAgentName] = useState("");
  const [agentDescription, setAgentDescription] = useState("");
  const [agentCapabilities, setAgentCapabilities] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function login() {
    setLoading(true);
    setError("");
    try {
      const response = await api("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      localStorage.setItem("edumesh_token", response.access_token);
      setToken(response.access_token);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function loadData() {
    if (!token) return;
    setLoading(true);
    try {
      const [overviewData, agentData, taskData, currentUser, sampleData] = await Promise.all([
        api("/api/v1/dashboard/overview"),
        api("/api/v1/dashboard/agents"),
        api("/api/v1/dashboard/tasks"),
        api("/api/v1/auth/me"),
        api("/api/v1/tasks/sample-data"),
      ]);
      setOverview(overviewData);
      setAgents(agentData);
      setTasks(taskData);
      setRole(currentUser.role);
      setAssessmentData((current) => current ?? sampleData);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function pollTask(taskId: string) {
    let task: any = null;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      task = await api(`/api/v1/tasks/${taskId}`);
      setSelectedTask(task);
      if (task.status !== "running") break;
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    await loadData();
    return task;
  }

  function updateStudentScore(index: number, score: number) {
    setAssessmentData((current) => {
      if (!current) return current;
      const students = current.students.map((student, studentIndex) =>
        studentIndex === index ? { ...student, score } : student,
      );
      return { ...current, students };
    });
    setAssessmentSaved(false);
  }

  async function saveAssessmentData() {
    if (!assessmentData) return;
    setLoading(true);
    setError("");
    try {
      await api("/api/v1/tasks/sample-data", {
        method: "PUT",
        body: JSON.stringify(assessmentData),
      });
      setAssessmentSaved(true);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function loadTrustData() {
    setError("");
    try {
      const [rankedAgents, submittedReviews] = await Promise.all([
        api("/api/v1/reputation/leaderboard"),
        api("/api/v1/reviews"),
      ]);
      setLeaderboard(rankedAgents);
      setReviews(submittedReviews);
    } catch (err) {
      setError(String(err));
    }
  }

  async function selectReviewTask(taskId: string) {
    setReviewTaskId(taskId);
    setReviewAgentId("");
    try {
      setReviewTask(taskId ? await api(`/api/v1/tasks/${taskId}`) : null);
    } catch (err) {
      setError(String(err));
    }
  }

  async function submitReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      await api("/api/v1/reviews", {
        method: "POST",
        body: JSON.stringify({
          task_id: reviewTaskId,
          agent_id: reviewAgentId,
          quality_score: reviewScore,
          comment: reviewComment,
        }),
      });
      setReviewComment("");
      await loadTrustData();
    } catch (err) {
      setError(String(err));
    }
  }

  async function loadSecurityData() {
    setError("");
    try {
      setSecurity(await api("/api/v1/dashboard/security"));
    } catch (err) {
      setSecurity([]);
      setSecurityMessage("Unable to load security event history.");
      setError(String(err));
    }
  }

  async function openPage(nextPage: Page) {
    setPage(nextPage);
    setError("");
    if (nextPage === "Trust") await loadTrustData();
    if (nextPage === "Security") await loadSecurityData();
  }

  async function decideTask(taskId: string, decision: "approve" | "reject") {
    setLoading(true);
    setError("");
    try {
      await api(`/api/v1/tasks/${taskId}/${decision}`, {
        method: "POST",
        body: JSON.stringify({ comments: "" }),
      });
      setSelectedTask(await api(`/api/v1/tasks/${taskId}`));
      await loadData();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function approveStudent(taskId: string, studentId: string) {
    setLoading(true);
    setError("");
    try {
      await api(`/api/v1/tasks/${taskId}/approve-student`, {
        method: "POST",
        body: JSON.stringify({ student_id: studentId }),
      });
      setSelectedTask(await api(`/api/v1/tasks/${taskId}`));
      await loadData();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function openTask(taskId: string) {
    setError("");
    try {
      const task = await api(`/api/v1/tasks/${taskId}`);
      setSelectedTask(task);
      if (task.status === "running") void pollTask(taskId);
    } catch (err) {
      setError(String(err));
    }
  }

  async function retryTask(taskId: string) {
    setLoading(true);
    setError("");
    try {
      await api(`/api/v1/tasks/${taskId}/start`, { method: "POST" });
      setSelectedTask({
        id: taskId,
        status: "running",
        approval_status: "pending",
        state: { progress: 0, current_step: "Starting workflow", steps: [] },
      });
      await pollTask(taskId);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function runSecurityDemo(attack: "impersonation" | "fake-review" | "bad-work") {
    setLoading(true);
    setError("");
    setSecurityMessage("");
    try {
      const result = await api(`/api/v1/security/demo/${attack}`, { method: "POST" });
      const details = typeof result.details === "string" ? result.details : JSON.stringify(result.details);
      setSecurityMessage(`${result.attack}: ${result.passed ? "BLOCKED" : "FAILED"} — ${details}`);
      await loadSecurityData();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function createAndRunTask() {
    setLoading(true);
    setError("");
    try {
      if (!assessmentData) throw new Error("Assessment scores are still loading.");
      await api("/api/v1/tasks/sample-data", {
        method: "PUT",
        body: JSON.stringify(assessmentData),
      });
      setAssessmentSaved(true);
      const created = await api("/api/v1/tasks", {
        method: "POST",
        body: JSON.stringify({
          description: taskDescription,
          required_capabilities: ["classroom_insights", "lesson_plan", "parent_communication"],
          input_data: assessmentData,
        }),
      });
      await api(`/api/v1/tasks/${created.id}/start`, { method: "POST" });
      setSelectedTask({
        id: created.id,
        description: taskDescription,
        status: "running",
        approval_status: "pending",
        state: { progress: 0, current_step: "Starting workflow", steps: [] },
      });
      setPage("Tasks");
      await pollTask(created.id);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function registerAgent(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const capabilities = agentCapabilities.split(",").map((name) => name.trim()).filter(Boolean);
      if (!capabilities.length) throw new Error("Enter at least one capability.");
      await api("/api/v1/agents/register", {
        method: "POST",
        body: JSON.stringify({
          name: agentName,
          description: agentDescription,
          owner: "EduMesh Network",
          capabilities: capabilities.map((name) => ({ name, description: name, schema: {} })),
          permissions: [],
        }),
      });
      setAgentName("");
      setAgentDescription("");
      setAgentCapabilities("");
      await loadData();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function toggleAgent(agent: Agent) {
    setLoading(true);
    setError("");
    try {
      await api(`/api/v1/agents/${agent.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: agent.status === "active" ? "suspended" : "active" }),
      });
      await loadData();
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setToken(localStorage.getItem("edumesh_token"));
  }, []);

  useEffect(() => {
    if (token) loadData();
  }, [token]);

  if (!token) {
    return (
      <main className="login-shell">
        <section className="login-card">
          <div className="brand-mark">EM</div>
          <h1>EduMesh AI</h1>
          <p>Administrator access to your education agent network</p>
          <label>Email<input value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {error && <div className="error">{error}</div>}
          <button onClick={login} disabled={loading}>{loading ? "Signing in..." : "Sign in"}</button>
        </section>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <aside>
        <div className="brand"><span className="brand-mark">EM</span><strong>EduMesh AI</strong></div>
        <nav>{(["Overview", "Agents", "Tasks", "Trust", "Security"] as Page[]).map((item) => (
          <button key={item} className={page === item ? "active" : ""} onClick={() => openPage(item)}>{item}</button>
        ))}</nav>
        <button className="logout" onClick={() => { localStorage.removeItem("edumesh_token"); setToken(null); }}>Sign out</button>
      </aside>
      <main>
        <header><div><p className="eyebrow">{page.toUpperCase()} · ADMIN</p><h1>{page === "Overview" ? "Network control center" : page}</h1></div>{page === "Overview" && <button onClick={() => setPage("Tasks")}>+ Create assessment task</button>}</header>
        {error && <div className="error">{error}</div>}
        {page === "Overview" && <><section className="metrics">
          <article><span>Registered agents</span><strong>{overview?.total_agents ?? "-"}</strong></article>
          <article><span>Active agents</span><strong>{overview?.active_agents ?? "-"}</strong></article>
          <article><span>Total tasks</span><strong>{overview?.total_tasks ?? "-"}</strong></article>
          <article><span>Completed tasks</span><strong>{overview?.completed_tasks ?? "-"}</strong></article>
        </section>
        <div className="grid">
          <section className="panel"><h2>Agent marketplace</h2><AgentList agents={agents} /></section>
          <section className="panel"><h2>Task activity</h2><TaskList tasks={tasks.slice(0, 5)} onOpen={openTask} /></section>
        </div></>}
        {page === "Agents" && <div className="grid">
          <section className="panel"><h2>Registered agents</h2><AgentList agents={agents} onToggle={toggleAgent} /></section>
          <section className="panel"><h2>Register an agent</h2><form className="form" onSubmit={registerAgent}>
            <label>Agent name<input required value={agentName} onChange={(event) => setAgentName(event.target.value)} /></label>
            <label>Description<input required value={agentDescription} onChange={(event) => setAgentDescription(event.target.value)} /></label>
            <label>Capabilities (comma separated)<input required value={agentCapabilities} onChange={(event) => setAgentCapabilities(event.target.value)} placeholder="classroom_insights, assessment_analysis" /></label>
            <button disabled={loading}>{loading ? "Saving..." : "Register agent"}</button>
          </form></section>
        </div>}
        {page === "Tasks" && <div className="grid">
          <section className="panel"><h2>Assessment scores</h2>
            <p className="hint">Edit student scores, save them to the database, or save and run all three agents.</p>
            <div className="score-table-wrap"><table className="score-table">
              <thead><tr><th>Student ID</th><th>Score / 100</th><th>Result band</th></tr></thead>
              <tbody>{(assessmentData?.students ?? []).map((student, index) => (
                <tr key={student.student_id}>
                  <td>{student.student_id}</td>
                  <td><input aria-label={`Score for ${student.student_id}`} type="number" min="0" max="100" step="0.1" value={student.score} onChange={(event) => updateStudentScore(index, Number(event.target.value))} /></td>
                  <td><span className={`score-band ${student.score < 60 ? "support" : "progress"}`}>{student.score < 60 ? "Needs support" : "On track"}</span></td>
                </tr>
              ))}</tbody>
            </table></div>
            <h3>Topic marks</h3>
            <div className="topic-scores">{Object.entries(assessmentData?.topic_marks ?? {}).map(([topic, marks]) => <span key={topic}><b>{topic}</b> {marks.join(" · ")}</span>)}</div>
            <div className="actions">
              <button onClick={saveAssessmentData} disabled={loading || assessmentSaved}>{loading ? "Saving..." : assessmentSaved ? "Scores saved" : "Save score changes"}</button>
              <button onClick={createAndRunTask} disabled={loading || !assessmentData}>{loading ? "Running agents..." : "Save and run all agents"}</button>
            </div>
            <label className="task-description">Task description<input required value={taskDescription} onChange={(event) => setTaskDescription(event.target.value)} /></label>
            <h2 className="subheading">Task history</h2><TaskList tasks={tasks} onOpen={openTask} />
          </section>
          <section className="panel"><h2>Task workflow</h2>{selectedTask ? <>
            <p><b>Status:</b> {selectedTask.status} · {selectedTask.approval_status}</p>
            <p>{selectedTask.description}</p>
            {selectedTask.status === "running" && <WorkflowProgress state={selectedTask.state} />}
            {selectedTask.state?.error_details?.length > 0 && <div className="error">{selectedTask.state.error_details.join("; ")}</div>}
            {selectedTask.state?.classroom_insights && <ClassroomCard
              output={selectedTask.state.classroom_insights.result}
              llmSource={selectedTask.state.classroom_insights.execution_metadata?.llm_source}
              verification={verificationFor(selectedTask, "classroom")}
            />}
            {selectedTask.state?.lesson_plan && <LessonCard
              output={selectedTask.state.lesson_plan.result}
              llmSource={selectedTask.state.lesson_plan.execution_metadata?.llm_source}
              verification={verificationFor(selectedTask, "lesson")}
            />}
            {selectedTask.state?.parent_message && <StudentDrafts
              drafts={selectedTask.state.parent_message.result?.student_drafts ?? []}
              enabled={selectedTask.status === "awaiting_approval"}
              onApprove={(studentId) => approveStudent(selectedTask.id, studentId)}
              busy={loading}
            />}
            {selectedTask.status === "awaiting_approval" && <div className="actions approval-actions">
              <button onClick={() => decideTask(selectedTask.id, "approve")} disabled={loading}>Approve all students</button>
              <button className="secondary" onClick={() => decideTask(selectedTask.id, "reject")} disabled={loading}>Reject all</button>
            </div>}
            {["rejected", "failed"].includes(selectedTask.status) && selectedTask.approval_status === "pending" && selectedTask.state?.error_details?.length > 0 && <div className="actions"><button onClick={() => retryTask(selectedTask.id)} disabled={loading}>{loading ? "Retrying..." : "Retry workflow"}</button></div>}
          </> : <p className="empty">Select a task to inspect its outputs and approval state.</p>}</section>
        </div>}
        {page === "Trust" && <div className="grid"><section className="panel"><h2>Reputation leaderboard</h2>{leaderboard.length ? <div className="table">
          <div className="table-head"><span>Agent</span><span>Reputation</span><span>Verified successes</span><span>Failures</span></div>
          {leaderboard.map((item) => <div className="table-row" key={item.agent_id}><strong>{item.name}</strong><span>{Number(item.reputation).toFixed(1)}</span><span>{item.successful_tasks}</span><span>{item.failed_tasks}</span></div>)}
        </div> : <p className="empty">No reputation entries are available yet.</p>}
          <h2 className="subheading">Submitted reviews</h2>{reviews.length ? reviews.map((review, index) => <article className="task-row" key={`${review.task_id}-${review.agent_id}-${index}`}><strong>{agents.find((agent) => agent.id === review.agent_id)?.name ?? "Agent"} · {review.quality_score}/100</strong><p>{review.comment || "No comment"} · {review.created_at}</p></article>) : <p className="empty">No reviews have been submitted.</p>}
        </section><section className="panel"><h2>Review a completed task</h2>
          <form className="form" onSubmit={submitReview}>
            <label>Completed task<select required value={reviewTaskId} onChange={(event) => void selectReviewTask(event.target.value)}><option value="">Select a task</option>{tasks.filter((task) => ["completed", "rejected"].includes(task.status)).map((task) => <option key={task.id} value={task.id}>{task.description}</option>)}</select></label>
            <label>Participating agent<select required value={reviewAgentId} onChange={(event) => setReviewAgentId(event.target.value)}><option value="">Select an agent</option>{(reviewTask?.state?.selected_agents ?? []).map((agentId: string) => <option key={agentId} value={agentId}>{agents.find((agent) => agent.id === agentId)?.name ?? agentId}</option>)}</select></label>
            <label>Quality score (0–100)<input type="number" min="0" max="100" required value={reviewScore} onChange={(event) => setReviewScore(Number(event.target.value))} /></label>
            <label>Review note<input value={reviewComment} onChange={(event) => setReviewComment(event.target.value)} /></label>
            <button disabled={!reviewTaskId || !reviewAgentId}>Submit review</button>
          </form>
          <p className="hint">Only admins who participated in a completed or rejected task can review an agent. Reviews do not override automatic verification.</p>
        </section></div>}
        {page === "Security" && <section className="panel"><h2>Security attack demonstrations</h2>
          <p className="empty">Admin security checks exercise the API's signature, review, and output verification paths. Current account: {email} ({role}).</p>
          <div className="actions">
            {(["impersonation", "fake-review", "bad-work"] as const).map((attack) => <button key={attack} onClick={() => runSecurityDemo(attack)} disabled={loading || role !== "admin"}>{attack === "bad-work" ? "Test fabricated statistics" : attack === "fake-review" ? "Test fake review" : "Test agent impersonation"}</button>)}
          </div>
          {securityMessage && <div className="success">{securityMessage}</div>}
          {error && <div className="error">{error}</div>}
          <h3>Recent security events</h3>
          {security.length ? security.map((event) => <article className="task-row" key={event.id}><strong>{event.event_type}</strong><p>{event.severity} · {event.actor} · {event.created_at}</p></article>) : <p className="empty">{securityMessage || "No events to display, or your role cannot view network security events."}</p>}
        </section>}
      </main>
    </div>
  );
}

function AgentList({ agents, onToggle }: { agents: Agent[]; onToggle?: (agent: Agent) => void }) {
  return <div className="agent-list">{agents.map((agent) => (
    <article key={agent.id}><div className="avatar">{agent.name.slice(0, 1)}</div><div><strong>{agent.name}</strong><p>{agent.description}</p><p>{agent.capabilities?.join(", ")}</p></div><span className={`status ${agent.status}`}>{agent.status}</span><b>{agent.reputation.toFixed(1)}</b>{onToggle && <button className="small-button" onClick={() => onToggle(agent)}>{agent.status === "active" ? "Suspend" : "Activate"}</button>}</article>
  ))}{!agents.length && <p className="empty">No agents are registered.</p>}</div>;
}

function TaskList({ tasks, onOpen }: { tasks: any[]; onOpen: (taskId: string) => void }) {
  return <>{tasks.length ? tasks.map((task) => (
    <button className="task-row task-button" key={task.id} onClick={() => onOpen(task.id)}><strong>{task.description}</strong><p>{task.status} · {task.approval_status}{task.status === "running" ? ` · ${task.progress}% · ${task.current_step}` : ""}</p></button>
  )) : <p className="empty">No tasks yet. Run the demo task.</p>}</>;
}

function verificationFor(task: any, agent: string) {
  return task.state?.verification_results?.find((result: any) => result.agent === agent);
}

function WorkflowProgress({ state }: { state: any }) {
  const steps = state?.steps ?? [];
  const progress = Number(state?.progress ?? 0);
  return <section className="workflow-progress" aria-live="polite">
    <div className="progress-heading"><strong>Agent workflow</strong><span>{progress}%</span></div>
    <div className="progress-track"><div className="progress-fill" style={{ width: `${progress}%` }} /></div>
    <p className="current-step">{state?.current_step ?? "Starting..."}</p>
    <ol className="progress-steps">{steps.map((step: any) => (
      <li className={`step-${step.status}`} key={step.key}><span className="step-dot" /><span>{step.label}</span><b>{step.status === "passed" ? "Passed" : step.status === "running" ? "Running" : step.status === "failed" ? "Failed" : step.status}</b></li>
    ))}</ol>
  </section>;
}

function ClassroomCard({
  output,
  llmSource,
  verification,
}: {
  output: any;
  llmSource: string;
  verification: any;
}) {
  const topics = Object.entries(output.topic_performance ?? {}) as [string, number][];
  const aiText = output.llm_enrichment || (llmSource === "groq" ? output.explanation : "");
  const explanation = llmSource === "groq"
    ? `The class has ${output.student_count} students and an average score of ${output.average_score}. Priority topics are ${output.weak_learning_areas?.join(", ") || "none identified"}.`
    : output.explanation;
  return <article className="agent-result">
    <header><div><span className="result-icon">01</span><div><h3>Classroom insights</h3><p>Calculated from the saved assessment scores</p></div></div><span className="passed-tag">{verification?.passed ? "Verified" : "Not verified"}</span></header>
    <div className="result-metrics">
      <div><span>Students</span><strong>{output.student_count}</strong></div>
      <div><span>Class average</span><strong>{output.average_score}%</strong></div>
      <div><span>Need support</span><strong>{output.failed_student_count}</strong></div>
    </div>
    <h4>Topic performance</h4>
    <div className="topic-bars">{topics.map(([topic, score]) => <div key={topic} className="topic-bar-row"><span>{topic}</span><div className="mini-track"><i style={{ width: `${Math.min(100, Math.max(0, score))}%` }} /></div><b>{score}%</b></div>)}</div>
    <p className="insight-copy">{explanation}</p>
    {!!output.students_requiring_support?.length && <p className="hint">Students flagged for support: {output.students_requiring_support.join(", ")}</p>}
    {llmSource === "groq" && aiText && <details className="ai-enrichment"><summary>AI-generated explanation · not verified</summary><p>{aiText}</p></details>}
    <details className="evidence"><summary>Evidence references ({output.evidence?.length ?? 0})</summary><ul>{(output.evidence ?? []).map((item: any, index: number) => <li key={`${item.metric}-${index}`}>{item.metric?.replaceAll("_", " ")}: {typeof item.value === "object" ? JSON.stringify(item.value) : item.value} · {item.source}</li>)}</ul></details>
  </article>;
}

function LessonCard({
  output,
  llmSource,
  verification,
}: {
  output: any;
  llmSource: string;
  verification: any;
}) {
  return <article className="agent-result">
    <header><div><span className="result-icon">02</span><div><h3>{output.lesson_title}</h3><p>Improvement plan · {output.time_allocation?.total_minutes} minutes</p></div></div><span className="passed-tag">{verification?.passed ? "Verified" : "Not verified"}</span></header>
    <h4>Learning objectives</h4><ul className="objectives">{(output.learning_objectives ?? []).map((item: string) => <li key={item}>{item}</li>)}</ul>
    <h4>Teaching sequence</h4><ol className="activity-list">{(output.teaching_activities ?? []).map((item: any, index: number) => <li key={`${item.minute}-${index}`}><b>{item.minute} min</b><span>{item.activity}</span></li>)}</ol>
    <h4>Practice and assessment</h4>
    <div className="exercise-list">{(output.practice_exercises ?? []).map((exercise: any, index: number) => <div key={index}><b>Practice {index + 1} · {exercise.difficulty}</b><p>{exercise.prompt}</p></div>)}</div>
    <ul className="objectives">{(output.assessment_questions ?? []).map((item: any, index: number) => <li key={index}>{item.question}</li>)}</ul>
    <h4>Materials</h4><p>{(output.required_materials ?? []).join(" · ")}</p>
    {llmSource === "groq" && output.llm_enrichment && <details className="ai-enrichment"><summary>AI-generated suggestion · not verified</summary><p>{output.llm_enrichment}</p></details>}
  </article>;
}

function StudentDrafts({
  drafts,
  enabled,
  onApprove,
  busy,
}: {
  drafts: any[];
  enabled: boolean;
  onApprove: (studentId: string) => void;
  busy: boolean;
}) {
  return <article className="agent-result parent-results">
    <header><div><span className="result-icon">03</span><div><h3>Parent update drafts</h3><p>Private drafts · never sent automatically</p></div></div><span className="pending-tag">Admin approval required</span></header>
    <div className="student-draft-list">{drafts.map((draft) => <section className="student-draft" key={draft.student_id}>
      <header><div><h4>{draft.student_id}</h4><span className="hint">{draft.subject} · assessment {draft.score ?? "N/A"}/100</span></div><span className={`approval-tag ${draft.status}`}>{draft.status}</span></header>
      <p>{draft.draft}</p>
      <div className="home-practice"><b>Suggested home practice:</b> {(draft.home_practice ?? []).join(" · ")}</div>
      {enabled && draft.status !== "approved" && <button className="small-button" disabled={busy} onClick={() => onApprove(draft.student_id)}>Approve this student</button>}
    </section>)}</div>
    {!drafts.length && <p className="empty">No student drafts were produced.</p>}
  </article>;
}
