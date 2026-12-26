import { useCallback, useEffect, useRef, useState } from "react";

import { deleteUnpublishedFile, deleteUploadedFile, uploadFile } from "../services/r2Transfer";
import type { UploadPhase } from "../services/r2Transfer";
import { useTransferLifecycle } from "./useTransferLifecycle";

export type OfflineRecord = {
  fileName: string;
  objectKey: string;
  code: string;
  expiresAt: number;
  createdAt: number;
  deletionRequested?: boolean;
  unpublished?: boolean;
};

const retention = 24 * 60 * 60 * 1000;
const phaseLabels: Record<UploadPhase, string> = {
  hashing: "正在计算文件的 SHA-256...",
  authorizing: "正在获取上传授权...",
  uploading: "正在上传文件，请保持页面打开。",
  publishing: "上传完成，正在生成取件码...",
};

function readRecords(prefix: string, changedKey?: string): OfflineRecord[] | null {
  try {
    const records: OfflineRecord[] = [];
    const keys = changedKey
      ? [changedKey]
      : Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(prefix)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const { fileName, objectKey, code, expiresAt, createdAt, deletionRequested, unpublished } = JSON.parse(raw);
        if (typeof fileName !== "string" || !fileName ||
          typeof objectKey !== "string" || !objectKey || key !== prefix + encodeURIComponent(objectKey) ||
          !Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(createdAt) || createdAt > Date.now()) continue;
        if (unpublished === true) {
          if (code !== "" || deletionRequested !== true) continue;
        } else if (typeof code !== "string" || !/^\d{8}$/.test(code)) continue;
        records.push({
          fileName, objectKey, code, expiresAt, createdAt,
          ...(deletionRequested === true ? { deletionRequested: true } : {}),
          ...(unpublished === true ? { unpublished: true } : {}),
        });
      } catch {
        // An invalid entry must not hide other uploads.
      }
    }
    return records.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return null;
  }
}

function useOfflineRecords(storageKey: string) {
  const prefix = storageKey + ":";
  const [snapshot, setSnapshot] = useState(() => readRecords(prefix));
  const [storageWarning, setStorageWarning] = useState(snapshot === null);
  const latest = useRef(snapshot ?? []);

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      const key = event.key;
      if (key !== null && !key.startsWith(prefix)) return;
      // Read the latest value, even when multiple storage events are queued.
      const updates = readRecords(prefix, key ?? undefined);
      if (!updates) {
        setStorageWarning(true);
        return;
      }
      const next = key === null ? updates : [
        ...updates,
        ...latest.current.filter((item) => prefix + encodeURIComponent(item.objectKey) !== key),
      ].sort((a, b) => b.createdAt - a.createdAt);
      latest.current = next;
      setSnapshot(next);
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [prefix]);

  const save = useCallback((change: (items: OfflineRecord[]) => OfflineRecord[]) => {
    // Only persist changed entries. A stale tab must never overwrite another
    // tab's uploads or recreate files that were removed there.
    const previous = new Map(latest.current.map((item) => [item.objectKey, item]));
    const next = change(latest.current).filter((item) => item.createdAt > Date.now() - retention);
    latest.current = next;
    setSnapshot(next);
    try {
      for (const item of next) {
        if (previous.get(item.objectKey) !== item) {
          localStorage.setItem(prefix + encodeURIComponent(item.objectKey), JSON.stringify(item));
        }
        previous.delete(item.objectKey);
      }
      for (const objectKey of previous.keys()) localStorage.removeItem(prefix + encodeURIComponent(objectKey));
    } catch {
      setStorageWarning(true);
    }
  }, [prefix]);

  useEffect(() => {
    if (!snapshot?.length) return;
    const oldest = Math.min(...snapshot.map((item) => item.createdAt));
    const timeout = window.setTimeout(() => save((items) => items), Math.max(0, oldest + retention - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [snapshot, save]);

  const records = (snapshot ?? []).filter((item) => item.createdAt > Date.now() - retention);
  return { records, save, storageWarning };
}

export function useOfflineUploads(userId: string) {
  // UploadPanel is keyed by the signed-in user, including when switching accounts directly.
  const storageKey = `file-transfer:offline:${encodeURIComponent(userId)}`;
  const { records, save, storageWarning } = useOfflineRecords(storageKey);
  const [file, setSelectedFile] = useState<File | null>(null);
  const [currentKey, setCurrentKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState("");
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const upload = useTransferLifecycle();
  const deletion = useTransferLifecycle();

  const setFile = (next: File | null) => {
    setSelectedFile(next);
    setCurrentKey("");
    setProgress(0);
    setStatus("");
    setError("");
  };

  const start = async () => {
    if (!file || busy || deleting) return;
    const operation = upload.start();
    setBusy(true);
    setProgress(0);
    setError("");
    const updateProgress = (bytes: number, total: number, start: number, weight: number) => {
      if (upload.isCurrent(operation)) setProgress(start + weight * (total ? bytes / total : 1));
    };
    try {
      const { descriptor, pickup } = await uploadFile({
        file,
        signal: operation.signal,
        // Persist even if the sender has cancelled while publication was in flight.
        onCleanupPending: (objectKey) => {
          const record: OfflineRecord = {
            objectKey, fileName: file.name, createdAt: Date.now(), expiresAt: 0,
            code: "", deletionRequested: true, unpublished: true,
          };
          save((items) => [record, ...items.filter((item) => item.objectKey !== objectKey)]);
        },
        onPhase: (phase) => {
          if (upload.isCurrent(operation)) setStatus(phaseLabels[phase]);
        },
        onHashProgress: (bytes, total) => updateProgress(bytes, total, 0, 10),
        onUploadProgress: (bytes, total) => updateProgress(bytes, total, 10, 89),
      });
      if (!upload.isCurrent(operation)) return;
      // Do not persist the signed URL, the encoded protocol, or any R2 credentials.
      const record: OfflineRecord = {
        code: pickup.code,
        fileName: file.name,
        objectKey: descriptor.route.objectKey,
        expiresAt: Math.min(pickup.expiresAt, descriptor.route.expiresAt),
        createdAt: Date.now(),
      };
      save((items) => [record, ...items.filter((item) => item.objectKey !== record.objectKey)]);
      setCurrentKey(record.objectKey);
      setSelectedFile(null);
      setStatus("离线上传完成，可以关闭页面。接收方可在有效期内取件。");
      setProgress(100);
    } catch (caught) {
      if (!upload.isCurrent(operation)) return;
      setError(caught instanceof Error ? caught.message : "离线上传失败，请重试。");
      setProgress(0);
    } finally {
      if (upload.isCurrent(operation)) {
        upload.finish(operation);
        setBusy(false);
      }
    }
  };

  const cancel = () => {
    upload.cancel();
    setBusy(false);
    setProgress(0);
    setError("");
    setStatus("离线上传已取消，可以重新开始。");
  };

  const remove = async (record: OfflineRecord) => {
    if (busy || deleting) return;
    const operation = deletion.start();
    setDeleting(record.objectKey);
    // Revoking the pickup and deleting the object can succeed independently.
    // Keep the management record but stop offering its link once deletion starts.
    setStatus("");
    setError("");
    save((items) => items.map((item) => item.objectKey === record.objectKey ? { ...item, deletionRequested: true } : item));
    try {
      const { code, objectKey, fileName } = record;
      if (record.unpublished) {
        await deleteUnpublishedFile({ objectKey, fileName, signal: operation.signal });
      } else {
        await deleteUploadedFile({ code, objectKey, fileName, signal: operation.signal });
      }
      if (!deletion.isCurrent(operation)) return;
      save((items) => items.filter((item) => item.objectKey !== objectKey));
      if (currentKey === objectKey) setFile(null);
      setStatus(record.unpublished ? "已清理未发布的云端文件。" : "离线文件已删除，取件码和分享链接已失效。");
    } finally {
      if (deletion.isCurrent(operation)) {
        deletion.finish(operation);
        setDeleting("");
      }
    }
  };

  return {
    file, records, current: records.find((entry) => entry.objectKey === currentKey),
    busy, deleting, progress, status, error, storageWarning,
    setFile, reset: () => setFile(null), start, cancel, remove,
  };
}

export type OfflineUploads = ReturnType<typeof useOfflineUploads>;
