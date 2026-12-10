const P: Record<string, string> = {
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  plus: "M12 5v14M5 12h14",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1-3-2 .5-1.5-1.5.5-2-3-1-1 2h-2l-1-2-3 1 .5 2L6 8l-2-.5-1 3 2 1v2l-2 1 1 3 2-.5L7.5 18l-.5 2 3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z",
  x: "M6 6l12 12M18 6L6 18",
  folderplus: "M3 6h6l2 2h10v11H3zM12 11v6M9 14h6",
  pencil: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  move: "M3 6h6l2 2h10v11H3zM8 13h8M13 10l3 3-3 3",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
  check: "M5 12l5 5 9-10",
  crop: "M7 3v14h14M3 7h14v14",
  refresh: "M20 6v5h-5M4 18v-5h5M18 11a7 7 0 0 0-12-3M6 13a7 7 0 0 0 12 3",
  copy: "M9 9h11v11H9zM5 15V4h11",
  open: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  wand: "M5 19L16 8M14 6l1-3 1 3 3 1-3 1-1 3-1-3-3-1zM6 6l.5-1.5L8 4 6.5 3.5 6 2 5.5 3.5 4 4l1.5.5z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01",
  frame: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  menu: "M4 7h16M4 12h16M4 17h16",
  page: "M7 3h7l4 4v14H7zM14 3v4h4",
  pages: "M9 3h6l4 4v11H9zM15 3v4h4M5 7v14h10",
  cloudoff: "M4 4l16 16M8 8a5 5 0 0 0-1 9h10M17 17a4 4 0 0 0 .5-7.9A6 6 0 0 0 11 6",
  select: "M5 5h14v14H5zM8.5 12l2.5 2.5 4.5-5",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  rotl: "M4 6v5h5M4 11a8 8 0 1 1 2 6",
  rotr: "M20 6v5h-5M20 11a8 8 0 1 0-2 6",
  folder: "M3 6h6l2 2h10v11H3z",
  folderopen: "M3 19V5h6l2 2h8v3M3 19l2.5-9H22l-2.5 9z",
  home: "M4 11l8-7 8 7M6 10v10h12V10M10 20v-6h4v6",
  back: "M15 5l-7 7 7 7",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5h.01",
  merge: "M4 4h8v8H4zM12 12h8v8h-8z",
  split: "M12 3v18M4 6h5v12H4zM15 6h5v12h-5z",
  ai: "M11 4l1.8 5.2L18 11l-5.2 1.8L11 18l-1.8-5.2L4 11l5.2-1.8zM18.5 15v5M16 17.5h5",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  eyeoff: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM4 4l16 16",
  send: "M4 12l16-8-6 16-3-7zM11 13l9-9",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
};

export default function Icon({ name, size = 20 }: { name: keyof typeof P | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name]} />
    </svg>
  );
}
