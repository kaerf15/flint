import { useState, type JSX } from "react";
import { ArrowLeft } from "lucide-react";
import type { Account } from "@flint/core";
import { Button } from "../../ui";
import { ImapStep } from "./ImapStep";
import { ProviderMark } from "./ProviderMark";
import { PROVIDERS, presetById, type ProviderId } from "./providers";
import styles from "./onboarding.module.css";

type Choice = "choose" | ProviderId;

type Props = {
  onDone: (account: Account) => void;
  onCancel?: () => void;
  welcome?: boolean;
  /** Sign in again to an existing account. Opens straight at the auth-code / password form. */
  reauth?: Account;
};

export function AddAccount({ onDone, onCancel, welcome, reauth }: Props): JSX.Element {
  const [choice, setChoice] = useState<Choice>(
    reauth ? (reauth.provider === "gmail" ? "gmail" : reauth.provider === "ews" ? "exchange" : "other") : "choose",
  );
  const heading = welcome ? (choice === "choose" ? "添加你的第一个账户" : "添加账户") : null;

  const body = (
    <div className={styles.step}>
      {choice !== "choose" && !reauth ? (
        <Button variant="ghost" size="sm" className={styles.back} icon={<ArrowLeft size={14} strokeWidth={1.5} />} onClick={() => setChoice("choose")}>所有服务商</Button>
      ) : null}
      {choice === "choose" ? <Choices onPick={setChoice} /> : null}
      {choice !== "choose" ? <ImapStep key={choice} preset={presetById(choice)} reauth={reauth} onDone={onDone} /> : null}
      {onCancel ? <div className={styles.actions}><Button variant="ghost" onClick={onCancel}>取消</Button></div> : null}
    </div>
  );

  if (!welcome) return body;
  return (
    <div className={styles.welcome}>
      <div className={styles.welcomeInner}>
        <header className={styles.hero}>
          <h1 className="t-display">{heading}</h1>
          {choice === "choose" ? <p className={styles.lede}>Flint 是一款免费邮件客户端。你的邮件始终保存在本地电脑上，不会发送给我们。</p> : null}
        </header>
        {body}
      </div>
    </div>
  );
}

function Choices({ onPick }: { onPick: (c: Choice) => void }) {
  return (
    <div className={styles.choices}>
      {PROVIDERS.map((p) => (
        <button key={p.id} type="button" className={styles.choice} onClick={() => onPick(p.id)}>
          <span className={styles.choiceIcon} aria-hidden><ProviderMark id={p.id} /></span>
          <span className={styles.choiceText}>
            <span className={styles.choiceTitle} style={{ display: "block" }}>{p.label}</span>
            <span className={styles.choiceDesc} style={{ display: "block" }}>{p.description}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
