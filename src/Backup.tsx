// Data export / import (JSON backup): saved macros, recipe sets, the
// stat profile, and both masters in one file, so the data survives a
// browser reset (everything else lives in localStorage) and can move
// between browsers and environments. The file carries a
// schemaVersion; importing a file replaces everything, so it asks
// for confirmation with the counts first. The whole payload is
// re-validated on import (api.ts).

import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";

type State = ApiResponse<typeof api, "getState">;
type ImportPayload = Parameters<typeof api.importData>[0];

const BACKUP_FORMAT = "ff14-macro-tool-backup";
const BACKUP_SCHEMA_VERSION = 1;

const btnCls =
  "rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-50";

function buildExport(data: State): ImportPayload & {
  format: string;
  exportedAt: string;
} {
  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    macros: data.macros.map((m) => ({
      name: m.name,
      recipeLevel: m.recipeLevel,
      cp: m.cp,
      craftsmanship: m.craftsmanship,
      control: m.control,
      durabilityMax: m.durabilityMax,
      requiredProgress: m.requiredProgress,
      requiredQuality: m.requiredQuality,
      initialQuality: m.initialQuality,
      cosmicSteadyHandAllowed: m.cosmicSteadyHandAllowed,
      foodOn: m.foodOn,
      medicineOn: m.medicineOn,
      steps: m.steps,
    })),
    recipeSets: data.recipeSets.map((r) => ({
      name: r.name,
      cosmicSteadyHandAllowed: r.cosmicSteadyHandAllowed,
      items: r.items,
    })),
    profile: data.profile,
    skills: data.skills.map((s) => ({
      name: s.name,
      category: s.category,
      progressEff: s.progressEff,
      qualityEff: s.qualityEff,
      durability: s.durability,
      fullRestore: s.fullRestore,
      cp: s.cp,
      inner: s.inner,
      waitSeconds: s.waitSeconds,
    })),
    difficulties: data.difficulties.map((d) => ({
      label: d.label,
      progDiv: d.progDiv,
      progFactor: d.progFactor,
      qualDiv: d.qualDiv,
      qualFactor: d.qualFactor,
    })),
  };
}

/** Light check for a readable error; api.importData validates every
 *  field on import. */
function parseBackup(text: string): ImportPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("JSONとして読み取れませんでした。");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("バックアップファイルの形式ではありません。");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== BACKUP_FORMAT) {
    throw new Error("このツールのバックアップファイルではありません。");
  }
  if (obj.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new Error(
      `対応していないスキーマバージョンです（${String(obj.schemaVersion)}）。`,
    );
  }
  for (const key of ["macros", "recipeSets", "skills", "difficulties"]) {
    if (!Array.isArray(obj[key])) {
      throw new Error(`「${key}」が含まれていません。`);
    }
  }
  if (typeof obj.profile !== "object" || obj.profile === null) {
    throw new Error("ステータス設定が含まれていません。");
  }
  return obj as unknown as ImportPayload;
}

export function BackupSection({
  data,
  onImported,
}: {
  data: State;
  /** Called after a successful import so the caller can drop local
   *  copies (draft / profile / auto-build rows) of the replaced data. */
  onImported: () => void;
}) {
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState<{
    fileName: string;
    payload: ImportPayload;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const importMutation = useMutation({
    mutationFn: (payload: ImportPayload) => api.importData(payload),
    onSuccess: () => {
      setPending(null);
      setStatus("インポートしました。");
      onImported();
    },
    onError: (e) => setStatus(`インポートエラー: ${e.message}`),
  });

  const exportData = () => {
    const payload = buildExport(data);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
    const a = document.createElement("a");
    a.href = url;
    a.download = `ff14-macro-tool-backup-${stamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatus(
      `エクスポートしました（マクロ${payload.macros.length}件・レシピセット${payload.recipeSets.length}件）。`,
    );
  };

  const onFileChosen = async (file: File) => {
    setStatus("");
    try {
      const payload = parseBackup(await file.text());
      setPending({ fileName: file.name, payload });
    } catch (e) {
      setPending(null);
      setStatus(
        `読み取れませんでした: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  return (
    <section
      aria-label="データのバックアップ"
      className="mt-4 rounded-lg bg-[var(--surface)] p-3 shadow-sm sm:p-4"
    >
      <h2 className="text-sm font-bold">データのバックアップ</h2>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        データはこのブラウザに保存されています。保存済みマクロ・レシピセット・ステータス設定・スキルマスタ・製作難易度マスタをJSONファイルに書き出して保管できます。ブラウザのデータを削除すると消えてしまうため、定期的なエクスポートをおすすめします。インポートすると現在のデータはすべてファイルの内容に置き換わります（未保存の編集は含まれません）。
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={btnCls} onClick={exportData}>
          エクスポート
        </button>
        <button
          type="button"
          className={btnCls}
          disabled={importMutation.isPending}
          onClick={() => fileInputRef.current?.click()}
        >
          インポート
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          aria-label="インポートするJSONファイル"
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void onFileChosen(file);
          }}
        />
        {status && (
          <span role="status" className="text-xs text-[var(--dim)]">
            {status}
          </span>
        )}
      </div>
      {pending && (
        <div className="mt-3 rounded-md bg-[var(--warn-bg)] px-3 py-2 text-sm text-[var(--warn)]">
          <p className="font-bold">
            「{pending.fileName}」で現在のデータをすべて置き換えますか？
          </p>
          <p className="num mt-1 text-xs">
            マクロ{pending.payload.macros.length}件・レシピセット
            {pending.payload.recipeSets.length}件・スキルマスタ
            {pending.payload.skills.length}件・製作難易度マスタ
            {pending.payload.difficulties.length}
            件とステータス設定が読み込まれ、現在の保存データは上書きされます。
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className={btnCls}
              disabled={importMutation.isPending}
              onClick={() => importMutation.mutate(pending.payload)}
            >
              {importMutation.isPending
                ? "インポート中…"
                : "上書きしてインポート"}
            </button>
            <button
              type="button"
              className={btnCls}
              disabled={importMutation.isPending}
              onClick={() => setPending(null)}
            >
              やめる
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
