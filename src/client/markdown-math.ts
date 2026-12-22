import type {} from "micromark-extension-math";
import type { Construct, Extension, State } from "micromark-util-types";
import type { Plugin } from "unified";

const BACKSLASH = 92;
const DOLLAR = 36;
const DIGIT_0 = 48;
const DIGIT_9 = 57;

function isLineEnding(code: number | null): boolean {
  return code !== null && code < -2;
}

function isSpace(code: number | null): boolean {
  return code === -2 || code === -1 || code === 32;
}

function isAsciiDigit(code: number | null): boolean {
  return code !== null && code >= DIGIT_0 && code <= DIGIT_9;
}

// Pandoc-style single-dollar inline math: rejects whitespace right after the
// opening `$` or right before the closing `$`, rejects a closing `$` followed
// by a digit or `$` (currency like `$0.50 ... $0.83`), and allows `\$` inside
// math without closing the expression prematurely.
const singleDollarMathText: Construct = {
  name: "mathText",
  previous(code) {
    return code !== DOLLAR || this.events.at(-1)?.[1].type === "characterEscape";
  },
  tokenize(effects, ok, nok) {
    let prevWasSpace = false;

    const start: State = (code) => {
      effects.enter("mathText");
      effects.enter("mathTextSequence");
      effects.consume(code);
      effects.exit("mathTextSequence");
      return afterOpen;
    };

    const afterOpen: State = (code) => {
      if (code === null || code === DOLLAR || isSpace(code) || isLineEnding(code)) {
        return nok(code);
      }
      return between(code);
    };

    const between: State = (code) => {
      if (code === null) return nok(code);
      if (code === DOLLAR) {
        if (prevWasSpace) return nok(code);
        effects.enter("mathTextSequence");
        effects.consume(code);
        effects.exit("mathTextSequence");
        return afterClose;
      }
      if (isLineEnding(code)) {
        prevWasSpace = true;
        effects.enter("lineEnding");
        effects.consume(code);
        effects.exit("lineEnding");
        return between;
      }
      effects.enter("mathTextData");
      return data(code);
    };

    const data: State = (code) => {
      if (code === null || code === DOLLAR || isLineEnding(code)) {
        effects.exit("mathTextData");
        return between(code);
      }
      prevWasSpace = isSpace(code);
      effects.consume(code);
      return code === BACKSLASH ? escaped : data;
    };

    const escaped: State = (code) => {
      if (code === DOLLAR || code === BACKSLASH || code === 32) {
        effects.consume(code);
        return data;
      }
      return data(code);
    };

    const afterClose: State = (code) => {
      if (code === DOLLAR || isAsciiDigit(code)) return nok(code);
      effects.exit("mathText");
      return ok(code);
    };

    return start;
  },
};

export const singleDollarMathExtension = {
  text: {
    [DOLLAR]: singleDollarMathText,
  },
};

export const remarkSingleDollarMath: Plugin = function remarkSingleDollarMath() {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  (data.micromarkExtensions ??= []).push(singleDollarMathExtension);
};
