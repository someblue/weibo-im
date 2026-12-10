import { getDatabase, runInTransaction } from "./db";

export interface DownloadedFileRecord {
  messageId: string;
  attachmentUrl: string;
  localPath: string;
  filename: string;
  byteLength: number;
  contentType: string;
  savedAt: number;
}

interface DownloadedFileRow {
  message_id: string;
  attachment_url: string;
  local_path: string;
  filename: string;
  byte_length: number | bigint;
  content_type: string;
  saved_at: number | bigint;
}

function fromRow(row: DownloadedFileRow): DownloadedFileRecord {
  return {
    messageId: row.message_id,
    attachmentUrl: row.attachment_url,
    localPath: row.local_path,
    filename: row.filename,
    byteLength: Number(row.byte_length),
    contentType: row.content_type,
    savedAt: Number(row.saved_at),
  };
}

export function getDownloadedFile(
  messageId: string,
  attachmentUrl: string
): DownloadedFileRecord | null {
  const row = getDatabase().prepare(`
    select message_id, attachment_url, local_path, filename, byte_length, content_type, saved_at
    from downloaded_files
    where message_id = ? and attachment_url = ?
  `).get(messageId, attachmentUrl) as DownloadedFileRow | undefined;
  return row ? fromRow(row) : null;
}

export function upsertDownloadedFile(record: DownloadedFileRecord, owner?: string): void {
  runInTransaction(() => {
    const db = getDatabase();
    db.prepare(`
    insert into downloaded_files (
      message_id, attachment_url, local_path, filename, byte_length, content_type, saved_at
    ) values (?, ?, ?, ?, ?, ?, ?)
    on conflict (message_id, attachment_url) do update set
      local_path = excluded.local_path,
      filename = excluded.filename,
      byte_length = excluded.byte_length,
      content_type = excluded.content_type,
      saved_at = excluded.saved_at
  `).run(
      record.messageId,
      record.attachmentUrl,
      record.localPath,
      record.filename,
      record.byteLength,
      record.contentType,
      record.savedAt
    );
    db.prepare("delete from backup_download_owners where message_id=? and attachment_url=?")
      .run(record.messageId, record.attachmentUrl);
    if (owner) db.prepare("insert into backup_download_owners values (?,?,?)")
      .run(record.messageId, record.attachmentUrl, owner);
  });
}

export function deleteDownloadedFile(messageId: string, attachmentUrl: string): void {
  getDatabase().prepare(`
    delete from downloaded_files where message_id = ? and attachment_url = ?
  `).run(messageId, attachmentUrl);
}
