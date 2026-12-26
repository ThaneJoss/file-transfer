import { CheckCircle2, Copy, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { PrimaryButton, SecondaryButton } from "../../../component/TransferControls";
import { copyText } from "../../../lib/browser/clipboard";
import type { OfflineRecord, OfflineUploads } from "../hooks/useOfflineUploads";

export function OfflineFiles({ uploads, reset }: { uploads: OfflineUploads; reset: () => void }) {
  const { current, records, storageWarning } = uploads;
  return (
    <>
      {current ? (
        <div className="pickup-ticket" data-testid="upload-complete">
          <div className="pickup-ticket__header">
            <span className="flex items-center gap-2 text-xs font-semibold text-positive">
              <CheckCircle2 aria-hidden="true" size={16} />
              离线上传完成
            </span>
            <SecondaryButton onClick={reset} disabled={Boolean(uploads.deleting)}>
              <RefreshCw aria-hidden="true" size={16} />
              发送另一个文件
            </SecondaryButton>
          </div>
          <OfflineFile key={current.objectKey} record={current} uploads={uploads} featured />
        </div>
      ) : records.length > 0 && (
        <section aria-label="本机离线文件" data-testid="offline-history" className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">本机离线文件</h3>
          <p className="mt-1 text-xs leading-5 text-muted">仅显示此浏览器中当前账号近 24 小时的上传记录。</p>
          <ul className="divide-y divide-gray-200">
            {records.map((record) => (
              <li className="py-3" key={record.objectKey}>
                <OfflineFile record={record} uploads={uploads} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {storageWarning && (
        <p role="alert" className="warning-callout">
          浏览器无法更新本机记录。刷新后记录可能丢失或过时，请在关闭页面前完成管理。
        </p>
      )}
    </>
  );
}

function OfflineFile({
  record,
  uploads,
  featured = false,
}: {
  record: OfflineRecord;
  uploads: OfflineUploads;
  featured?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [expired, setExpired] = useState(() => Date.now() >= record.expiresAt);
  const deleting = uploads.deleting === record.objectKey;
  const disabled = uploads.busy || Boolean(uploads.deleting);
  useEffect(() => {
    const timeout = window.setTimeout(() => setExpired(true), Math.max(0, record.expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [record.expiresAt]);

  const copy = async (link: boolean) => {
    if (Date.now() >= record.expiresAt) {
      setExpired(true);
      return;
    }
    try {
      const url = new URL(window.location.pathname, window.location.origin);
      url.searchParams.set("code", record.code);
      await copyText(link ? url.toString() : record.code);
      setCopied(link ? "分享链接已复制。接收方无需登录。" : "取件码已复制。");
    } catch (caught) {
      setCopied(caught instanceof Error ? caught.message : "复制失败，请手动复制取件码。");
    }
  };
  const remove = async () => {
    setConfirm(false);
    setCopied("");
    setError("");
    try {
      await uploads.remove(record);
    } catch (caught) {
      setError(caught instanceof Error ? `删除失败，${caught.message}` : "删除失败，请检查网络后重试。");
    }
  };

  return (
    <div className="grid min-w-0 gap-2.5">
      <strong className={`block truncate text-sm text-ink ${featured ? "text-center" : ""}`} title={record.fileName}>
        {record.fileName}
      </strong>
      {record.deletionRequested || expired ? (
        <p role="status" className="text-xs text-muted">
          {deleting ? "正在删除离线文件..." : record.unpublished ? "取件码未发布，云端文件待清理。" : record.deletionRequested ? "删除未完成，请重试。" : "取件码已过期，仍可删除文件。"}
        </p>
      ) : (
        <div className={featured ? "pickup-ticket__code" : "flex flex-wrap items-center gap-2 text-sm"}>
          <span className="text-xs font-semibold text-muted">8 位取件码</span>
          <strong className="font-mono text-ink" data-testid={featured ? "pickup-code" : "offline-code"}>{record.code}</strong>
          <span className="text-xs text-muted">有效至 {new Date(record.expiresAt).toLocaleString("zh-CN")}</span>
        </div>
      )}
      {confirm && (
        <p role="alert" className="text-sm leading-6 text-danger">
          删除后取件码和分享链接将失效，已下载的副本无法撤回。确定删除此文件吗？
        </p>
      )}
      <div className={`flex flex-wrap gap-2 ${featured ? "justify-center" : ""}`}>
        {confirm ? (
          <>
            <SecondaryButton onClick={() => setConfirm(false)}>取消删除</SecondaryButton>
            <SecondaryButton disabled={disabled} onClick={() => void remove()}>
              <span className="text-danger">确认删除</span>
            </SecondaryButton>
          </>
        ) : (
          <>
            {!record.deletionRequested && !expired && (
              <>
                <PrimaryButton onClick={() => void copy(true)}>
                  <Copy aria-hidden="true" size={16} />
                  复制分享链接
                </PrimaryButton>
                <SecondaryButton onClick={() => void copy(false)}>
                  <Copy aria-hidden="true" size={16} />
                  仅复制取件码
                </SecondaryButton>
              </>
            )}
            <SecondaryButton
              disabled={disabled}
              onClick={() => record.deletionRequested ? void remove() : setConfirm(true)}
            >
              <Trash2 aria-hidden="true" size={16} className="text-danger" />
              <span className="text-danger">{deleting ? "删除中..." : record.deletionRequested ? "重试删除" : "删除文件"}</span>
            </SecondaryButton>
          </>
        )}
      </div>
      {error && <p role="alert" className="error-callout">{error}</p>}
      {copied && !expired && <p role="status" className="text-xs text-primary">{copied}</p>}
    </div>
  );
}
