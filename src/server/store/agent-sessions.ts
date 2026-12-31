import { assertView, registry } from "@/server/accounts/registry";

import type { AgentId, AgentSessionRecord } from "@/types/agent";
import type { ConversationKey } from "@/types/api";
import { getDatabase } from "./db";
import { asNumber } from "./ord";

/**
 * Index of the ACP sessions this app started (ADR-0003 D7). Stage 2 owns the runtime; the store
 * only keeps the record, mapping the camelCase wire shape to the snake_case columns.
 */
export type AgentSessionPatch = Partial<Omit<AgentSessionRecord, "id">>;

const SELECT_COLUMNS =
  "id, agent_id, acp_session_id, title, cwd, model, effort, conversation_key, prompt_count, created_at, updated_at";

interface RawAgentSessionRecord {
  id: string;
  agent_id: string;
  acp_session_id: string;
  title: string | null;
  cwd: string;
  model: string | null;
  effort: string | null;
  conversation_key: string | null;
  prompt_count: number | bigint;
  created_at: number | bigint;
  updated_at: number | bigint;
}

function toRecord(record: RawAgentSessionRecord): AgentSessionRecord {
  return {
    id: record.id,
    agentId: record.agent_id as AgentId,
    acpSessionId: record.acp_session_id,
    title: record.title,
    cwd: record.cwd,
    model: record.model,
    effort: record.effort,
    conversationKey: record.conversation_key as ConversationKey | null,
    promptCount: asNumber(record.prompt_count),
    createdAt: asNumber(record.created_at),
    updatedAt: asNumber(record.updated_at),
  };
}

const COLUMN_BY_FIELD: Record<keyof AgentSessionPatch, string> = {
  agentId: "agent_id",
  acpSessionId: "acp_session_id",
  title: "title",
  cwd: "cwd",
  model: "model",
  effort: "effort",
  conversationKey: "conversation_key",
  promptCount: "prompt_count",
  createdAt: "created_at",
  updatedAt: "updated_at",
};

export function sessionOwner() {
  assertView();
  return process.env.WEIBO_DESKTOP_KEY ? (registry().current()?.uid ?? "guest") : "";
}

export function listAgentSessions(): AgentSessionRecord[] {
  const records = getDatabase()
    .prepare(`select ${SELECT_COLUMNS} from agent_sessions where owner=? order by updated_at desc, id asc`)
    .all(sessionOwner()) as unknown as RawAgentSessionRecord[];
  return records.map(toRecord);
}

export function getAgentSession(id: string): AgentSessionRecord | null {
  const record = getDatabase()
    .prepare(`select ${SELECT_COLUMNS} from agent_sessions where id = ? and owner=?`)
    .get(id, sessionOwner()) as unknown as RawAgentSessionRecord | undefined;
  return record ? toRecord(record) : null;
}

export interface SessionSelection {
  launchId: string;
  model?: string;
  effort?: string;
}

/** Kept off the public history wire shape. Legacy sessions are bound on first load. */
export function getSessionSelection(id: string): SessionSelection | null {
  const row = getDatabase()
    .prepare("select launch_id, selected_model, selected_effort from agent_sessions where id = ? and owner=?")
    .get(id, sessionOwner()) as
    | { launch_id: string | null; selected_model: string | null; selected_effort: string | null }
    | undefined;
  return row?.launch_id
    ? {
        launchId: row.launch_id,
        model: row.selected_model ?? undefined,
        effort: row.selected_effort ?? undefined,
      }
    : null;
}

export function saveSessionSelection(id: string, selection: SessionSelection) {
  getDatabase()
    .prepare(
      "update agent_sessions set launch_id=?, selected_model=?, selected_effort=? where id=? and owner=?",
    )
    .run(selection.launchId, selection.model ?? null, selection.effort ?? null, id, sessionOwner());
}

export function insertAgentSession(record: AgentSessionRecord, selection?: SessionSelection): void {
  getDatabase()
    .prepare(
      `insert into agent_sessions (
         id, agent_id, acp_session_id, title, cwd, model, effort,
         conversation_key, prompt_count, created_at, updated_at, launch_id, selected_model, selected_effort,owner
       ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.agentId,
      record.acpSessionId,
      record.title,
      record.cwd,
      record.model,
      record.effort,
      record.conversationKey,
      record.promptCount,
      record.createdAt,
      record.updatedAt,
      selection?.launchId ?? null,
      selection?.model ?? null,
      selection?.effort ?? null,
      sessionOwner(),
    );
}

export function updateAgentSession(id: string, patch: AgentSessionPatch): AgentSessionRecord | null {
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];
  for (const field of Object.keys(patch) as (keyof AgentSessionPatch)[]) {
    const value = patch[field];
    if (value === undefined) {
      continue;
    }
    assignments.push(`${COLUMN_BY_FIELD[field]} = ?`);
    values.push(value as string | number | null);
  }
  if (assignments.length === 0) {
    return getAgentSession(id);
  }
  getDatabase()
    .prepare(`update agent_sessions set ${assignments.join(", ")} where id = ? and owner=?`)
    .run(...values, id, sessionOwner());
  return getAgentSession(id);
}

export function deleteAgentSession(id: string): boolean {
  const result = getDatabase()
    .prepare("delete from agent_sessions where id = ? and owner=?")
    .run(id, sessionOwner());
  return asNumber(result.changes) > 0;
}
