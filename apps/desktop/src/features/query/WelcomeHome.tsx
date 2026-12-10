import markUrl from "../../assets/mark.png";
import { ShortcutKeys } from "../../app/keybindings";

export interface WelcomeAction {
  id: string;
  label: string;
  shortcut: string;
  run: () => void;
}

export function WelcomeHome({ actions }: { actions: WelcomeAction[] }) {
  return (
    <div className="query-blank">
      <img className="query-watermark" src={markUrl} alt="" />
      {actions.length > 0 ? (
        <div className="query-welcome">
          {actions.map((action) => (
            <button key={action.id} type="button" onClick={action.run}>
              <span>{action.label}</span>
              <ShortcutKeys shortcut={action.shortcut} />
            </button>
          ))}
        </div>
      ) : <p>Nenhuma consulta aberta.</p>}
    </div>
  );
}
