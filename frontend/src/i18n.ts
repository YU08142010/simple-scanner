export type Lang = "auto" | "ja" | "en";

const ja = {
  name: "名前",
  del: "削除",
  delete_dir: (n: string) => `${n} を削除`,
  search: "検索",
  shoot: "撮影",
  add: "追加",
  settings: "設定",
  new_folder: "新規フォルダ",
  rename: "名前変更",
  move: "移動",
  save: "保存",
  discard: "破棄",
  close: "閉じる",
  download: "ダウンロード",
  processed: "補正済み",
  original: "元画像",
  crop: "切り取り",
  title: "タイトル",
  date: "日付",
  tags: "タグ",
  folder: "フォルダ",
  retry: "再実行",
  apply: "適用",
  auto: "自動",
  whole: "全体",
  cancel: "キャンセル",
  detect: "検出",
  server: "サーバー",
  device: "端末",
  auto_shutter: "自動シャッター",
  continuous: "連続撮影",
  color: "色味",
  soft: "ナチュラル",
  normal: "標準",
  vivid: "あざやか",
  language: "言語",
  lang_auto: "自動",
  check: "確認",
  update_to: (v: string) => `v${v} に更新`,
  camera_error: "カメラを使用できません",
  shutter: "撮影",
  open: "開く",
  duplicate: "複製",
};

const en: typeof ja = {
  name: "Name",
  del: "Delete",
  delete_dir: (n: string) => `Delete ${n}`,
  search: "Search",
  shoot: "Scan",
  add: "Add",
  settings: "Settings",
  new_folder: "New folder",
  rename: "Rename",
  move: "Move",
  save: "Save",
  discard: "Discard",
  close: "Close",
  download: "Download",
  processed: "Enhanced",
  original: "Original",
  crop: "Crop",
  title: "Title",
  date: "Date",
  tags: "Tags",
  folder: "Folder",
  retry: "Retry",
  apply: "Apply",
  auto: "Auto",
  whole: "Whole",
  cancel: "Cancel",
  detect: "Detection",
  server: "Server",
  device: "Device",
  auto_shutter: "Auto shutter",
  continuous: "Continuous",
  color: "Color",
  soft: "Soft",
  normal: "Normal",
  vivid: "Vivid",
  language: "Language",
  lang_auto: "Auto",
  check: "Check",
  update_to: (v: string) => `Update to v${v}`,
  camera_error: "Camera unavailable",
  shutter: "Shutter",
  open: "Open",
  duplicate: "Duplicate",
};

const dicts = { ja, en };
let current: "ja" | "en" = "en";

export function resolveLang(l: Lang): "ja" | "en" {
  if (l === "ja" || l === "en") return l;
  return (navigator.language || "").toLowerCase().startsWith("ja") ? "ja" : "en";
}

export function setLang(l: Lang) {
  current = resolveLang(l);
  document.documentElement.lang = current;
}

export const t = <K extends keyof typeof ja>(k: K): (typeof ja)[K] => dicts[current][k];
