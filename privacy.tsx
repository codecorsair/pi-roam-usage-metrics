import { useId } from "react";
import css from "./web.module.css";

export function ProjectPrivacy({ enabled, change }: { enabled: boolean; change: (value: boolean) => void }) {
  const note = useId();
  return <section className={css.sources}>
    <h3>Report privacy</h3>
    <label className={css.privacy}><strong>Anonymize projects</strong>
      <input type="checkbox" role="switch" aria-describedby={note} checked={enabled} onChange={e => change(e.target.checked)} />
    </label>
    <p className={css.quiet} id={note}>Use consistent random names in your reports. Original projects, session files and exports stay unchanged.</p>
  </section>;
}
