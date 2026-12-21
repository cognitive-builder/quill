import { Download, Monitor, Globe, AppWindow } from "lucide-react";
import { Modal, useDesk, word } from "../client/ui.jsx";

export default function WordSetup() {
  const { close, show } = useDesk();
  return (
    <Modal title="Last step: Install in Word">
      <div className="form wordSetup">
        <p className="wordSetupLead">Takes under 30 seconds.</p>
        <a className="btn primary wordSetupAction" href="/manifest.xml" download>
          <Monitor size={16} />
          Finish setup in Word for Desktop
        </a>
        <a className="btn outline wordSetupAction" href="/manifest.xml" download>
          <Globe size={16} />
          Finish setup in Word 365 Online
        </a>
        <ol>
          <li>
            Download the Quill manifest, then trust the local certificate if Word asks. Keep{" "}
            <code>npm run word</code> running on this computer.
          </li>
          <li>
            <b>Word for Desktop:</b> add the manifest folder as a trusted catalog, restart Word, and open Quill
            from Add-ins.
          </li>
          <li>
            <b>Word 365 Online:</b> Home → Add-ins → Upload My Add-in, select the manifest, then open Quill.
          </li>
          <li>Choose <b>Review open document</b>. One connected pane is enough.</li>
        </ol>
        <p>
          Not using Word?{" "}
          {word ? (
            <button type="button" className="blueText" onClick={close}>
              Continue in this review pane
            </button>
          ) : (
            <button type="button" className="blueText" onClick={close}>
              Use Quill in your browser
            </button>
          )}
        </p>
        <a className="btn outline" href="/manifest.xml" download>
          <Download size={16} />
          Download manifest
        </a>
        <button className="outline" onClick={() => show({ type: "share" })}>
          <AppWindow size={16} />
          Try two browser reviewers
        </button>
        <small>See docs/WORD.md for certificate, catalog, and recovery steps. A browser tab is not Word.</small>
      </div>
    </Modal>
  );
}
