import { Component, type ReactNode } from "react";
import clsx from "clsx";
import { Button } from "./Button";
import styles from "./ErrorBoundary.module.css";

type Props = { children: ReactNode; className?: string };
type State = { error: Error | null };

/**
 * Catches a render crash below it and shows "Something went wrong" with a Reload button instead of a blank window.
 * Wraps the whole app; panes can wrap themselves too so one bad message doesn't take the rest down.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className={clsx(styles.plane, this.props.className)} role="alert">
        <h2 className={clsx("t-headline-sm", styles.title)}>出错了</h2>
        <p className={styles.desc}>Flint 遇到了无法恢复的错误。请重新加载窗口以继续使用，你的邮件和草稿已保存。</p>
        {error.message ? <p className={clsx("t-data", styles.detail)}>{error.message}</p> : null}
        <Button variant="ghost" className={styles.action} onClick={() => window.location.reload()}>重新加载</Button>
      </div>
    );
  }
}
