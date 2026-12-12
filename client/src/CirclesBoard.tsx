import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

export interface CirclePerson {
  name: string;
  role: "primary" | "secondary";
}

export interface CircleOrb {
  key: string;
  id?: string;
  index: number;
  label: string;
  named: boolean;
  members: CirclePerson[];
  activity: number;
}

type DropMode = "primary" | "secondary";

function enterIsImeConfirm(e: {
  keyCode: number;
  nativeEvent: { isComposing: boolean };
  currentTarget: HTMLInputElement;
}): boolean {
  if (e.nativeEvent.isComposing || e.keyCode === 229) return true;
  return e.currentTarget.dataset.imeJustEnded === "1";
}

function markImeEnded(el: HTMLInputElement) {
  el.dataset.imeJustEnded = "1";
  queueMicrotask(() => {
    delete el.dataset.imeJustEnded;
  });
}

function ringPoint(i: number, n: number, radius: number) {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(n, 1);
  return { x: Math.cos(a) * radius, y: Math.sin(a) * radius };
}

export function CirclesBoard({
  manualGroups,
  autoGroups,
  allFriends,
  circleOptions,
  membershipOf,
  primaryOverrideOf,
  isDemo,
  colorOf,
  renderAvatar,
  onCreate,
  onRename,
  onDelete,
  onRenameAuto,
  onSetPrimary,
  onAddSecondary,
  onRemoveSecondary,
  onClearMembership,
  onSelectFriend,
}: {
  manualGroups: CircleOrb[];
  autoGroups: CircleOrb[];
  allFriends: { name: string; score: number }[];
  circleOptions: { key: string; label: string }[];
  membershipOf: (friend: string) => { primary: string; secondary: string[] };
  primaryOverrideOf: (friend: string) => string | null;
  isDemo: boolean;
  colorOf: (index: number) => string;
  renderAvatar: (name: string, size: number) => ReactNode;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onRenameAuto: (index: number, name: string | null) => void;
  onSetPrimary: (friend: string, key: string | null) => void;
  onAddSecondary: (friend: string, key: string) => void;
  onRemoveSecondary: (friend: string, key: string) => void;
  onClearMembership: (friend: string) => void;
  onSelectFriend: (name: string) => void;
}) {
  const groups = useMemo(
    () => [
      ...manualGroups.map((g) => ({ ...g, manual: true })),
      ...autoGroups.map((g) => ({ ...g, manual: false })),
    ],
    [manualGroups, autoGroups],
  );
  const groupOf = useCallback(
    (key: string | null) => groups.find((g) => g.key === key) ?? null,
    [groups],
  );
  const labelOf = useCallback(
    (key: string) => circleOptions.find((o) => o.key === key)?.label ?? key,
    [circleOptions],
  );

  const [focusKey, setFocusKey] = useState<string | null>(null);
  const focus = groupOf(focusKey);
  const [dropMode, setDropMode] = useState<DropMode>("primary");
  const [query, setQuery] = useState("");
  const [trayLimit, setTrayLimit] = useState(80);
  const [selected, setSelected] = useState<string[]>([]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const [newName, setNewName] = useState("");
  const [newError, setNewError] = useState("");
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const lastClick = useRef<string | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    if (focusKey && !groupOf(focusKey)) setFocusKey(null);
  }, [focusKey, groupOf]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...allFriends]
      .filter((f) => !q || f.name.toLowerCase().includes(q))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "zh-Hant"));
  }, [allFriends, query]);
  const tray = filtered.slice(0, trayLimit);

  const toggle = (name: string, shift: boolean) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    setSelected((cur) => {
      const has = cur.includes(name);
      if (shift && lastClick.current) {
        const names = filtered.map((f) => f.name);
        const a = names.indexOf(lastClick.current);
        const b = names.indexOf(name);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          const range = names.slice(lo, hi + 1);
          return [...new Set([...cur, ...range])];
        }
      }
      lastClick.current = name;
      return has ? cur.filter((n) => n !== name) : [...cur, name];
    });
  };

  const applyTo = (names: string[], key: string, mode: DropMode) => {
    for (const name of names) {
      if (mode === "secondary") onAddSecondary(name, key);
      else onSetPrimary(name, key);
    }
  };

  const removeFrom = (group: (typeof groups)[number], names: string[]) => {
    for (const name of names) {
      const member = group.members.find((m) => m.name === name);
      if (!member) continue;
      if (member.role === "secondary") onRemoveSecondary(name, group.key);
      else if (primaryOverrideOf(name) === group.key) onSetPrimary(name, null);
    }
  };

  const dragRef = useRef<{
    names: string[];
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const [drag, setDrag] = useState<{
    names: string[];
    x: number;
    y: number;
    over: string | null;
  } | null>(null);
  const dragStateRef = useRef<typeof drag>(null);
  dragStateRef.current = drag;

  const dropKeyAt = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest("[data-drop-key]")?.getAttribute("data-drop-key") ?? null;
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.active) {
        if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 7) return;
        d.active = true;
      }
      setDrag({
        names: d.names,
        x: e.clientX,
        y: e.clientY,
        over: dropKeyAt(e.clientX, e.clientY),
      });
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      const cur = dragStateRef.current;
      setDrag(null);
      if (!d?.active || !cur) return;
      suppressClick.current = true;
      const over = dropKeyAt(e.clientX, e.clientY) ?? cur.over;
      if (!over) return;
      const mode: DropMode = e.shiftKey || e.altKey ? "secondary" : dropMode;
      if (over === "__clear__") {
        for (const name of d.names) onClearMembership(name);
      } else if (over === "__remove__" || over === "__tray__") {
        if (focus) removeFrom(focus, d.names);
      } else {
        applyTo(d.names, over, mode);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dropMode, focus, onAddSecondary, onClearMembership, onRemoveSecondary, onSetPrimary]);

  const startDrag = (name: string, e: ReactPointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const names = selectedSet.has(name) ? selected : [name];
    dragRef.current = {
      names,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
    };
  };

  const create = () => {
    const name = newName.trim();
    if (!name) {
      setNewError("先輸入圈子名稱");
      return;
    }
    setNewError("");
    setNewName("");
    onCreate(name);
  };

  const saveEdit = () => {
    if (!focus) return;
    const name = editName.trim();
    if (name) {
      if (focus.manual && focus.id) onRename(focus.id, name);
      else onRenameAuto(focus.index, name);
    }
    setEditing(false);
  };

  const membershipLine = (name: string) => {
    const m = membershipOf(name);
    const extra = m.secondary.map(labelOf);
    return `主圈子 ${labelOf(m.primary)}${extra.length ? ` · 附加 ${extra.join("、")}` : ""}`;
  };

  const hint =
    drag?.over === "__clear__"
      ? "放開＝回到自動分群"
      : drag?.over === "__remove__" || drag?.over === "__tray__"
        ? "放開＝移出這個圈子"
        : drag?.over
          ? dropMode === "secondary"
            ? "放開＝加入附加圈子"
            : "放開＝設為主圈子"
          : "";

  return (
    <div className="absolute inset-0 flex flex-col bg-[#f0f2f5]">
      <div className="shrink-0 border-b border-[var(--border)] bg-white px-3 py-2.5 sm:px-5">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setTrayLimit(80);
            }}
            placeholder="搜尋朋友"
            aria-label="搜尋朋友"
            className="min-w-[140px] flex-1 rounded-md border border-[var(--border)] bg-white px-3 py-1.5 text-sm outline-none"
          />
          <div className="seg" role="group" aria-label="拖進去之後的所屬">
            <button
              type="button"
              className="seg-btn px-3 py-1.5 text-sm"
              aria-pressed={dropMode === "primary"}
              onClick={() => setDropMode("primary")}
            >
              設為主圈子
            </button>
            <button
              type="button"
              className="seg-btn px-3 py-1.5 text-sm"
              aria-pressed={dropMode === "secondary"}
              onClick={() => setDropMode("secondary")}
            >
              加入附加圈子
            </button>
          </div>
          <span className="text-sm text-[var(--dim)]">已選 {selected.length}</span>
          {selected.length > 0 && (
            <button
              type="button"
              className="text-sm text-[var(--accent)]"
              onClick={() => setSelected([])}
            >
              清除選取
            </button>
          )}
        </div>
        <div className="mx-auto mt-2 flex max-w-6xl flex-wrap items-center gap-2">
          <input
            ref={nameInputRef}
            type="text"
            value={newName}
            maxLength={50}
            onChange={(e) => setNewName(e.target.value)}
            onCompositionEnd={(e) => markImeEnded(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || enterIsImeConfirm(e)) return;
              create();
            }}
            placeholder="新圈子名稱"
            aria-label="新圈子名稱"
            className="w-40 rounded-md border border-[var(--border)] bg-white px-3 py-1.5 text-sm outline-none"
          />
          <button
            type="button"
            className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-white"
            onClick={create}
          >
            建立圈子
          </button>
          {newError && (
            <span role="alert" className="text-sm text-[var(--accent)]">
              {newError}
            </span>
          )}
          <p className="min-w-[220px] flex-1 text-xs leading-relaxed text-[var(--dim)]">
            點朋友可複選，Shift 連選。拖到圈子上套用上面的所屬；按住 Shift 放開則改為附加圈子。主圈子決定關係圖的位置與顏色。
          </p>
        </div>
        {selected.length > 0 && (
          <div className="mx-auto mt-2 flex max-w-6xl flex-wrap items-center gap-2">
            {focus && (
              <>
                <button
                  type="button"
                  className="rounded-md bg-[var(--accent)] px-3 py-1 text-xs font-medium text-white"
                  onClick={() => applyTo(selected, focus.key, "primary")}
                >
                  設成「{focus.label}」的主圈子
                </button>
                <button
                  type="button"
                  className="rounded-md border border-[var(--border)] bg-white px-3 py-1 text-xs"
                  onClick={() => applyTo(selected, focus.key, "secondary")}
                >
                  加入「{focus.label}」附加
                </button>
                <button
                  type="button"
                  className="rounded-md border border-[var(--border)] bg-white px-3 py-1 text-xs"
                  onClick={() => removeFrom(focus, selected)}
                >
                  移出這個圈子
                </button>
              </>
            )}
            <button
              type="button"
              className="rounded-md border border-[var(--border)] bg-white px-3 py-1 text-xs text-[var(--dim)]"
              onClick={() => {
                for (const name of selected) onClearMembership(name);
              }}
            >
              回到自動分群
            </button>
            {selected.length === 1 && selected[0] && (
              <button
                type="button"
                className="rounded-md border border-[var(--border)] bg-white px-3 py-1 text-xs"
                onClick={() => onSelectFriend(selected[0]!)}
              >
                看明細
              </button>
            )}
            {selected.length === 1 && selected[0] && (
              <span className="text-xs text-[var(--dim)]">{membershipLine(selected[0])}</span>
            )}
          </div>
        )}
      </div>

      <div className="relative min-h-0 flex-1 overflow-auto">
        {focus ? (
          <FocusedCircle
            group={focus}
            others={groups.filter((g) => g.key !== focus.key)}
            colorOf={colorOf}
            renderAvatar={renderAvatar}
            selectedSet={selectedSet}
            dragOver={drag?.over ?? null}
            editing={editing}
            editName={editName}
            confirmDelete={confirmDelete}
            isDemo={isDemo}
            onBack={() => {
              setFocusKey(null);
              setEditing(false);
              setConfirmDelete(false);
            }}
            onEditName={setEditName}
            onStartEdit={() => {
              setEditing(true);
              setEditName(focus.label);
              setConfirmDelete(false);
            }}
            onSaveEdit={saveEdit}
            onCancelEdit={() => setEditing(false)}
            onResetName={() => {
              onRenameAuto(focus.index, null);
              setEditing(false);
            }}
            onAskDelete={() => setConfirmDelete(true)}
            onCancelDelete={() => setConfirmDelete(false)}
            onDelete={() => {
              if (focus.id) onDelete(focus.id);
              setFocusKey(null);
              setConfirmDelete(false);
            }}
            onToggle={toggle}
            onDragStart={startDrag}
            onOpen={setFocusKey}
          />
        ) : (
          <div className="mx-auto flex max-w-6xl flex-wrap content-start justify-center gap-x-10 gap-y-8 px-4 py-8">
            <button
              type="button"
              className="flex w-[168px] flex-col items-center gap-2"
              onClick={() => nameInputRef.current?.focus()}
            >
              <span className="flex h-[148px] w-[148px] items-center justify-center rounded-full border-2 border-dashed border-[#b0b3b8] bg-white text-3xl text-[var(--dim)]">
                +
              </span>
              <span className="text-sm text-[var(--dim)]">新圈子</span>
            </button>
            {groups.map((g) => (
              <Orb
                key={g.key}
                group={g}
                color={colorOf(g.index)}
                hot={drag?.over === g.key}
                renderAvatar={renderAvatar}
                onOpen={() => setFocusKey(g.key)}
              />
            ))}
            {manualGroups.length === 0 && (
              <p className="w-full text-center text-sm text-[var(--dim)]">
                還沒有自訂圈子。建立後，把下方朋友拖進去。
                {isDemo ? " 示範資料的自動圈子可以改名。" : " 自動圈子只依連帶編號，可改成你的名字。"}
              </p>
            )}
          </div>
        )}
      </div>

      <div
        data-drop-key={focus ? "__tray__" : undefined}
        className="shrink-0 border-t border-[var(--border)] bg-white shadow-[0_-4px_16px_rgba(0,0,0,0.04)]"
      >
        <div className="flex items-center justify-between gap-3 px-3 pt-2 sm:px-5">
          <p className="text-xs text-[var(--dim)]">
            朋友 {filtered.length.toLocaleString()} 位
            {focus ? " · 拖回這裡＝移出目前圈子" : " · 拖到上方圈子"}
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="text-xs text-[var(--accent)]"
              onClick={() =>
                setSelected((cur) => [...new Set([...cur, ...tray.map((f) => f.name)])])
              }
            >
              選取目前顯示
            </button>
            <span
              data-drop-key="__clear__"
              className="rounded-md border border-dashed px-2 py-1 text-xs"
              style={{
                borderColor: drag?.over === "__clear__" ? "#1877f2" : "var(--border)",
                background: drag?.over === "__clear__" ? "#e7f3ff" : "#fff",
                color: "var(--dim)",
              }}
            >
              拖到這裡＝回到自動分群
            </span>
          </div>
        </div>
        <div className="flex gap-1 overflow-x-auto px-2 py-2 sm:px-4">
          {tray.map((f) => {
            const on = selectedSet.has(f.name);
            const inFocus = focus?.members.some((m) => m.name === f.name) ?? false;
            return (
              <button
                key={f.name}
                type="button"
                title={membershipLine(f.name)}
                aria-pressed={on}
                className="relative flex w-[76px] shrink-0 touch-none flex-col items-center gap-1 rounded-md px-1 py-1"
                style={{ background: on ? "#e7f3ff" : "transparent" }}
                onClick={(e) => toggle(f.name, e.shiftKey)}
                onPointerDown={(e) => startDrag(f.name, e)}
              >
                <span
                  className="rounded-full"
                  style={{
                    boxShadow: on ? "0 0 0 2px #1877f2" : inFocus ? "0 0 0 2px #8ab4f8" : undefined,
                  }}
                >
                  {renderAvatar(f.name, 48)}
                </span>
                {on && (
                  <span className="absolute right-2 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-[#1877f2] text-[10px] text-white">
                    ✓
                  </span>
                )}
                <span className="w-full truncate text-center text-[11px] leading-tight">{f.name}</span>
              </button>
            );
          })}
          {filtered.length > tray.length && (
            <button
              type="button"
              className="shrink-0 self-center rounded-md border border-[var(--border)] px-3 py-8 text-sm"
              onClick={() => setTrayLimit((n) => n + 80)}
            >
              再顯示 80 位
            </button>
          )}
        </div>
      </div>

      {drag && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-50"
          style={{ left: drag.x + 14, top: drag.y + 16 }}
        >
          <div className="relative h-12 w-12">
            {drag.names.slice(0, 3).map((name, i) => (
              <span
                key={name}
                className="absolute rounded-full border-2 border-white shadow"
                style={{ left: i * 8, top: i * 4 }}
              >
                {renderAvatar(name, 40)}
              </span>
            ))}
            {drag.names.length > 1 && (
              <span className="absolute -right-2 -top-2 rounded-full bg-[#1877f2] px-1.5 text-xs font-medium text-white">
                {drag.names.length}
              </span>
            )}
          </div>
          {hint && (
            <span className="mt-1 block rounded-md bg-[#050505] px-2 py-1 text-xs text-white">
              {hint}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function Orb({
  group,
  color,
  hot,
  renderAvatar,
  onOpen,
}: {
  group: CircleOrb & { manual: boolean };
  color: string;
  hot: boolean;
  renderAvatar: (name: string, size: number) => ReactNode;
  onOpen: () => void;
}) {
  const shown = group.members.slice(0, 8);
  const extra = group.members.length - shown.length;
  const size = 148;
  return (
    <button
      type="button"
      data-drop-key={group.key}
      className="flex w-[168px] flex-col items-center gap-2"
      onClick={onOpen}
    >
      <span
        className="relative rounded-full border-2 bg-white"
        style={{
          width: size,
          height: size,
          borderColor: hot ? "#1877f2" : "#dadde1",
          background: hot ? "#e7f3ff" : "#fff",
          boxShadow: hot ? "0 0 0 4px rgba(24,119,242,0.15)" : undefined,
        }}
      >
        {shown.length === 0 && (
          <span className="absolute inset-0 flex items-center justify-center text-xs text-[var(--dim)]">
            空的
          </span>
        )}
        {shown.map((m, i) => {
          const p = ringPoint(i, shown.length, shown.length === 1 ? 0 : 46);
          const s = shown.length > 6 ? 28 : 34;
          return (
            <span
              key={`${m.role}-${m.name}`}
              className="absolute touch-none"
              style={{ left: size / 2 + p.x - s / 2, top: size / 2 + p.y - s / 2 }}
            >
              {renderAvatar(m.name, s)}
            </span>
          );
        })}
        {extra > 0 && (
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/90 px-1.5 text-[11px] text-[var(--dim)]">
            +{extra}
          </span>
        )}
      </span>
      <span className="flex max-w-full items-center gap-1.5 text-sm font-medium">
        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
        <span className="truncate">{group.label}</span>
      </span>
      <span className="text-xs text-[var(--dim)]">
        {group.members.length} 人 · {group.manual ? "自訂" : "自動"}
      </span>
    </button>
  );
}

function FocusedCircle({
  group,
  others,
  colorOf,
  renderAvatar,
  selectedSet,
  dragOver,
  editing,
  editName,
  confirmDelete,
  isDemo,
  onBack,
  onEditName,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onResetName,
  onAskDelete,
  onCancelDelete,
  onDelete,
  onToggle,
  onDragStart,
  onOpen,
}: {
  group: CircleOrb & { manual: boolean };
  others: (CircleOrb & { manual: boolean })[];
  colorOf: (index: number) => string;
  renderAvatar: (name: string, size: number) => ReactNode;
  selectedSet: Set<string>;
  dragOver: string | null;
  editing: boolean;
  editName: string;
  confirmDelete: boolean;
  isDemo: boolean;
  onBack: () => void;
  onEditName: (name: string) => void;
  onStartEdit: () => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onResetName: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
  onToggle: (name: string, shift: boolean) => void;
  onDragStart: (name: string, e: ReactPointerEvent) => void;
  onOpen: (key: string) => void;
}) {
  const ring = group.members.slice(0, 24);
  const rest = group.members.slice(24);
  const size = 360;
  const avatar = ring.length > 16 ? 36 : ring.length > 8 ? 44 : 52;
  const hot = dragOver === group.key;
  return (
    <div className="mx-auto flex max-w-6xl flex-col items-center px-4 py-4">
      <div className="mb-3 flex w-full flex-wrap items-center gap-2">
        <button type="button" className="text-sm text-[var(--accent)]" onClick={onBack}>
          ← 所有圈子
        </button>
        {editing ? (
          <>
            <input
              autoFocus
              value={editName}
              maxLength={50}
              onChange={(e) => onEditName(e.target.value)}
              onCompositionEnd={(e) => markImeEnded(e.currentTarget)}
              onKeyDown={(e) => {
                if (e.key === "Escape") onCancelEdit();
                if (e.key !== "Enter" || enterIsImeConfirm(e)) return;
                onSaveEdit();
              }}
              aria-label="圈子名稱"
              className="rounded-md border border-[var(--border)] px-3 py-1 text-sm"
            />
            <button type="button" className="text-sm text-[var(--accent)]" onClick={onSaveEdit}>
              儲存
            </button>
            <button type="button" className="text-sm text-[var(--dim)]" onClick={onCancelEdit}>
              取消
            </button>
            {!group.manual && group.named && (
              <button type="button" className="text-sm text-[var(--dim)]" onClick={onResetName}>
                恢復編號
              </button>
            )}
          </>
        ) : (
          <>
            <h2 className="text-lg font-bold">{group.label}</h2>
            <button type="button" className="text-sm text-[var(--dim)]" onClick={onStartEdit}>
              改名
            </button>
          </>
        )}
        <span className="text-sm text-[var(--dim)]">
          {group.members.length} 人 · {group.manual ? "自訂" : isDemo ? "示範自動圈子" : "自動圈子"}
        </span>
        {group.manual && !confirmDelete && (
          <button type="button" className="ml-auto text-sm text-[var(--dim)]" onClick={onAskDelete}>
            刪除圈子
          </button>
        )}
        {confirmDelete && (
          <span className="ml-auto flex items-center gap-2 text-sm">
            刪除後，成員的這個所屬會清掉。
            <button type="button" className="text-[var(--accent)]" onClick={onDelete}>
              確定刪除
            </button>
            <button type="button" className="text-[var(--dim)]" onClick={onCancelDelete}>
              取消
            </button>
          </span>
        )}
      </div>

      <div
        data-drop-key={group.key}
        className="relative rounded-full border-[3px] bg-white"
        style={{
          width: size,
          height: size,
          borderColor: hot ? "#1877f2" : "#dadde1",
          background: hot ? "#e7f3ff" : "#fff",
          boxShadow: hot ? "0 0 0 8px rgba(24,119,242,0.12)" : "0 8px 28px rgba(0,0,0,0.04)",
        }}
      >
        <span className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="mb-1 h-3 w-3 rounded-full" style={{ background: colorOf(group.index) }} />
          <span className="text-sm font-medium">{group.label}</span>
          <span className="mt-1 max-w-[140px] text-xs text-[var(--dim)]">把朋友拖進來</span>
        </span>
        {ring.map((m, i) => {
          const p = ringPoint(i, ring.length, ring.length === 1 ? 0 : size / 2 - avatar / 2 - 8);
          const on = selectedSet.has(m.name);
          return (
            <button
              key={`${m.role}-${m.name}`}
              type="button"
              title={`${m.name} · ${m.role === "primary" ? "主圈子" : "附加"}`}
              aria-pressed={on}
              className="absolute touch-none"
              style={{ left: size / 2 + p.x - avatar / 2, top: size / 2 + p.y - avatar / 2 }}
              onClick={(e) => onToggle(m.name, e.shiftKey)}
              onPointerDown={(e) => onDragStart(m.name, e)}
            >
              <span
                className="block rounded-full"
                style={{ boxShadow: on ? "0 0 0 3px #1877f2" : "0 0 0 2px #fff" }}
              >
                {renderAvatar(m.name, avatar)}
              </span>
              <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded bg-white px-1 text-[10px] text-[var(--dim)] shadow-sm">
                {m.role === "primary" ? "主" : "附加"}
              </span>
            </button>
          );
        })}
      </div>

      {rest.length > 0 && (
        <div className="mt-4 flex max-w-3xl flex-wrap justify-center gap-2">
          {rest.map((m) => {
            const on = selectedSet.has(m.name);
            return (
              <button
                key={`${m.role}-${m.name}`}
                type="button"
                aria-pressed={on}
                className="flex items-center gap-1.5 rounded-full border bg-white py-1 pl-1 pr-2 text-xs"
                style={{
                  borderColor: on ? "#1877f2" : "var(--border)",
                  background: on ? "#e7f3ff" : "#fff",
                }}
                onClick={(e) => onToggle(m.name, e.shiftKey)}
                onPointerDown={(e) => onDragStart(m.name, e)}
              >
                {renderAvatar(m.name, 22)}
                <span className="max-w-[8rem] truncate">{m.name}</span>
                <span className="text-[var(--dim)]">{m.role === "primary" ? "主" : "附加"}</span>
              </button>
            );
          })}
        </div>
      )}

      {others.length > 0 && (
        <div className="mt-5 flex w-full gap-2 overflow-x-auto pb-1">
          {others.map((g) => (
            <button
              key={g.key}
              type="button"
              data-drop-key={g.key}
              className="flex shrink-0 items-center gap-2 rounded-full border bg-white px-3 py-1.5 text-sm"
              style={{
                borderColor: dragOver === g.key ? "#1877f2" : "var(--border)",
                background: dragOver === g.key ? "#e7f3ff" : "#fff",
              }}
              onClick={() => onOpen(g.key)}
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: colorOf(g.index) }} />
              {g.label}
              <span className="text-xs text-[var(--dim)]">{g.members.length}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
