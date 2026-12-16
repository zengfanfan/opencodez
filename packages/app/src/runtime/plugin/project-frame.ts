import { uuid } from "@opencode/util/uuid"
import { Schema } from "effect"

const text = (maximum: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum))

const id = text(128)

/** The project frame can only send the messages this boundary explicitly accepts. */
const ProjectViewMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("focused") }),
  Schema.Struct({ type: Schema.Literal("removed"), id }),
  Schema.Struct({
    type: Schema.Literal("registered"),
    id,
    label: text(256),
    menu: Schema.optional(Schema.Literal("view")),
  }),
  Schema.Struct({
    type: Schema.Literal("notify"),
    request: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    title: text(256),
    body: Schema.optional(text(1024)),
  }),
])

export const decodeProjectViewMessage = Schema.decodeUnknownOption(ProjectViewMessage)

/**
 * The document's policy and executable bootstrap are host-owned. The bundle crosses only on the
 * port, then becomes a text node inside the sandbox, so it never becomes HTML in the host.
 */
export function projectFrameDocument() {
  const nonce = uuid()

  const bootstrap = `
    addEventListener("message", (event) => {
      if (event.source !== parent || event.data !== "opencode:project-plugin" || event.ports.length !== 1) return;
      const port = event.ports[0];
      addEventListener("focusin", () => port.postMessage({ type: "focused" }));
      addEventListener("pointerdown", () => port.postMessage({ type: "focused" }));
      const commands = new Map();
      const requests = new Map();
      let request = 0;
      port.onmessage = ({ data }) => {
        if (data.type === "command") {
          commands.get(data.id)?.();
          return;
        }
        if (data.type === "notification.result") {
          const complete = requests.get(data.request);
          requests.delete(data.request);
          complete?.(data.ok);
          return;
        }
        if (data.type !== "initialize" || window.opencodeProject) return;
        Object.defineProperty(window, "opencodeProject", { value: Object.freeze({
          options: data.options,
          register(command, run) {
            commands.set(command.id, run);
            port.postMessage({ type: "registered", id: command.id, label: command.label, menu: command.menu });
            return () => {
              if (commands.get(command.id) !== run) return;
              commands.delete(command.id);
              port.postMessage({ type: "removed", id: command.id });
            };
          },
          notify(title, body) {
            const id = request++;
            return new Promise((resolve) => {
              requests.set(id, resolve);
              port.postMessage({ type: "notify", request: id, title, body });
            });
          }
        }) });
        const entry = document.createElement("script");
        entry.nonce = document.querySelector("script").nonce;
        entry.textContent = data.code;
        document.head.append(entry);
      };
    }, { once: true });
  `

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><script nonce="${nonce}">${bootstrap}</script></head><body></body></html>`
}
