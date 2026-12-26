import { useCallback, useEffect, useRef, useState } from "react";

import { deleteUploadedFile, uploadFile } from "../services/r2Transfer";
import type { UploadPhase } from "../services/r2Transfer";
import { useTransferLifecycle } from "./useTransferLifecycle";

export type OfflineRecord = {
  fileName: string;
  objectKey: string;
  code: string;
  expiresAt: number;
  createdAt: number;
  deletionRequested?: boolean;
};

const retention = 24 * 60 * 60 * 1000;
const phaseLabels: Record<UploadPhase, string> = {
  hashing: "正在计算文件的 SHA-256...",
  authorizing: "正在获取上传授权...",
  uploading: "正在上传文件，请保持页面打开。",
  publishing: "上传完成，正在生成取件码...",
};

function readRecords(key: string): OfflineRecord[] | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((record) =>
      record && typeof record.fileName === "string" && record.fileName.length > 0 &&
      typeof record.objectKey === "string" && record.objectKey.length > 0 &&
      typeof record.code === "string" && /^\d{8}$/.test(record.code) &&
      Number.isSafeInteger(record.expiresAt) && Number.isSafeInteger(record.createdAt) &&
      record.createdAt <= Date.now(),
    ).map(({ fileName, objectKey, code, expiresAt, createdAt, deletionRequested }) => ({
      fileName, objectKey, code, expiresAt, createdAt,
      ...(deletionRequested === true ? { deletionRequested: true } : {}),
    }));
  } catch {
    return null;
  }
}

function useOfflineRecords(storageKey: string) {
  const [snapshot, setSnapshot] = useState(() => readRecords(storageKey));
  const [storageWarning, setStorageWarning] = useState(snapshot === null);
  const latest = useRef(snapshot ?? []);

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== null && event.key !== storageKey) return;
      const next = readRecords(storageKey);
      if (!next) {
        setStorageWarning(true);
        return;
      }
      latest.current = next;
      setSnapshot(next);
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [storageKey]);

  // An upload or deletion can outlive changes made by another tab.
  const save = useCallback((change: (items: OfflineRecord[]) => OfflineRecord[]) => {
    const next = change(latest.current).filter((item) => item.createdAt > Date.now() - retention);
    latest.current = next;
    setSnapshot(next);
    try {
      if (next.length) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
      setStorageWarning(false);
    } catch {
      setStorageWarning(true);
    }
  }, [storageKey]);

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
  const storageKey = `file-transfer:offline:${userId}`;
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
      await deleteUploadedFile({ code, objectKey, fileName, signal: operation.signal });
      if (!deletion.isCurrent(operation)) return;
      save((items) => items.filter((item) => item.objectKey !== objectKey));
      if (currentKey === objectKey) setFile(null);
      setStatus("离线文件已删除，取件码和分享链接已失效。");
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
