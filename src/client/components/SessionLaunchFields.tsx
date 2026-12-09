import { SESSION_EFFORTS, type SessionEffort } from "../../shared/session-launch-overrides";

import { t } from "../i18n";

export function SessionLaunchFields({
  model,
  effort,
  disabled,
  onModel,
  onEffort,
}: {
  model: string;
  effort: SessionEffort | "";
  disabled: boolean;
  onModel: (value: string) => void;
  onEffort: (value: SessionEffort | "") => void;
}) {
  return (
    <>
      <label>
        {t("launchModel")}
        <input
          value={model}
          placeholder={t("nativeLaunchDefault")}
          disabled={disabled}
          onChange={(event) => onModel(event.target.value)}
        />
      </label>
      <label>
        {t("launchEffort")}
        <select
          value={effort}
          disabled={disabled}
          onChange={(event) => {
            const value = event.target.value;
            onEffort(SESSION_EFFORTS.find((level) => level === value) ?? "");
          }}
        >
          <option value="">{t("nativeLaunchDefault")}</option>
          {SESSION_EFFORTS.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
