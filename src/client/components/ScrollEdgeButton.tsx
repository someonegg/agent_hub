import { t } from "../i18n";

export function ScrollEdgeButton({
  edge,
  onClick,
}: {
  edge: "top" | "bottom";
  onClick: () => void;
}) {
  const label = edge === "top" ? t("scrollToTop") : t("scrollToBottom");
  return (
    <button
      type="button"
      className="scroll-edge-button"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7"
          transform={edge === "bottom" ? "rotate(180 8 8)" : undefined}
        />
      </svg>
    </button>
  );
}
