import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

export const TOUR_STORAGE_KEY = "fb-1000-fans-tour-v1";

export const TOUR_STEPS = [
  {
    id: "demo",
    target: "tabs",
    title: "先看示範資料",
    body: "現在這份是虛構的示範資料，可以放心點。用上方分頁看關係圖、親近好友、好友、小圈圈和貼文分析。你自己的資料不會混進來。",
  },
  {
    id: "import",
    target: "quick",
    title: "匯入自己的 Facebook 資料",
    body: "不必乾等官方匯出。可把 README 裡的提示詞連同本站網址交給已連接 Facebook 的助理，請它只讀你自己的資料、做成 ZIP；或打開「更多 → 快速匯入」用書籤先抓。ZIP 從「更多 → 匯入封存」進來。完整歷史到了再覆蓋。解析都在你的瀏覽器完成。",
  },
  {
    id: "avatars",
    target: "avatars",
    title: "設定朋友頭像",
    body: "封存裡沒有頭像。打開「更多 → 朋友頭像」，把「抓 FB 朋友頭像」拖到書籤列。到已登入的朋友清單頁點書籤，下載 avatars.json，再回到這裡匯入。",
  },
  {
    id: "weights",
    target: "weights",
    title: "設定你認定的權重",
    body: "親密度不是 Facebook 官方分數。打開「更多 → 權重」，用滑桿調整留言、訊息往來、按讚／心情、我主動互動各要乘幾倍。改完存在這台瀏覽器，可以隨時回復預設。",
  },
] as const;

export type TourStepId = (typeof TOUR_STEPS)[number]["id"];

export function Tour({
  step,
  onStep,
  onClose,
}: {
  step: number;
  onStep: (n: number) => void;
  onClose: (done: boolean) => void;
}) {
  const current = TOUR_STEPS[step];
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useLayoutEffect(() => {
    const measure = () => {
      const el = document.querySelector(`[data-tour="${current.target}"]`);
      setRect(el ? el.getBoundingClientRect() : null);
    };
    measure();
    const id = window.setTimeout(measure, 60);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [current.target, step]);

  const last = step === TOUR_STEPS.length - 1;
  const pad = 6;
  const ring = rect
    ? {
        top: Math.max(4, rect.top - pad),
        left: Math.max(4, rect.left - pad),
        width: Math.min(window.innerWidth - 8, rect.width + pad * 2),
        height: rect.height + pad * 2,
      }
    : null;

  return createPortal(
    <div className="tour-root" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div className="tour-ring" style={ring ?? { top: 8, left: 8, width: 0, height: 0 }} />
      <div
        className="tour-card"
        style={
          ring && ring.top < 220
            ? { top: "auto", bottom: "max(12px, env(safe-area-inset-bottom))" }
            : { top: 12, bottom: "auto" }
        }
      >
        <p className="text-xs font-medium tabular-nums text-[var(--dim)]">
          教學 {step + 1} / {TOUR_STEPS.length}
        </p>
        <h2 id="tour-title" className="mt-1 font-display text-lg font-bold">
          {current.title}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">{current.body}</p>
        {last && (
          <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">
            之後隨時按頁首的「教學」可以再看一次。
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <button type="button" className="btn-ghost px-3.5 py-1.5 text-sm" onClick={() => onClose(false)}>
            跳過
          </button>
          {step > 0 && (
            <button
              type="button"
              className="btn-ghost px-3.5 py-1.5 text-sm"
              onClick={() => onStep(step - 1)}
            >
              上一步
            </button>
          )}
          <button
            type="button"
            className="btn-primary px-3.5 py-1.5 text-sm"
            onClick={() => (last ? onClose(true) : onStep(step + 1))}
          >
            {last ? "完成" : "下一步"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
