import { useEffect, useRef, useState } from "react";

import { copyText } from "../copy-text";

const FEEDBACK_RESET_MS = 2000;

export function useCopyFeedback() {
  const [feedback, setFeedback] = useState<"copied" | "copyFailed" | null>(null);
  const mounted = useRef(true);
  const resetTimer = useRef<number | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    };
  }, []);

  function copy(text: string) {
    void copyText(text).then((copied) => {
      if (!mounted.current) return;
      setFeedback(copied ? "copied" : "copyFailed");
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
      resetTimer.current = window.setTimeout(() => {
        resetTimer.current = null;
        setFeedback(null);
      }, FEEDBACK_RESET_MS);
    });
  }

  return { feedback, copy };
}
