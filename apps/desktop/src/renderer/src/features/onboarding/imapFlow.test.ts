import { describe, expect, it } from "vitest";
import { EMPTY_EWS_SERVER, EMPTY_SERVER, connectionProblems, describeServer, toInput, validateForm } from "./imapFlow";

const server = { ...EMPTY_SERVER, imapHost: "imap.x.com", smtpHost: "smtp.x.com" };
const ewsServer = { ...EMPTY_EWS_SERVER, imapHost: "webmail.corp.com" };

describe("validateForm", () => {
  it("reports every missing field", () => {
    expect(Object.keys(validateForm({ email: "a", name: "", password: "", server: null })).sort()).toEqual(["email", "name", "password", "server"]);
  });
  it("checks ports", () => {
    expect(validateForm({ email: "a@x.com", name: "A", password: "p", server: { ...server, imapPort: 0 } }).server).toMatch(/端口号/);
  });
  it("passes a full form", () => expect(validateForm({ email: "a@x.com", name: "A", password: "p", server })).toEqual({}));
  it("validates Exchange EWS without requiring a separate SMTP host", () => {
    expect(validateForm({ email: "a@corp.com", name: "A", password: "p", server: ewsServer }, "ews")).toEqual({});
    expect(validateForm({ email: "a@corp.com", name: "A", password: "", server: ewsServer }, "ews").password).toMatch(/密码/);
  });
});

describe("connection messages", () => {
  it("names each failing server", () => {
    const out = connectionProblems({ imap: "Login failed", smtp: "ok" }, server);
    expect(out).toEqual(["收件服务器（IMAP imap.x.com）：Login failed."]);
    expect(connectionProblems({ imap: "bad", smtp: "worse." }, null)).toHaveLength(2);
    expect(connectionProblems({ imap: "ok", smtp: "ok" }, server)).toEqual([]);
  });
  it("describes servers and fills the username", () => {
    expect(describeServer(server)).toContain("STARTTLS");
    expect(toInput({ email: " a@x.com ", name: "A", password: "p", server }, "imap").server?.username).toBe("a@x.com");
  });
  it("formats Exchange EWS servers and errors cleanly", () => {
    expect(describeServer(ewsServer, "ews")).toBe("Exchange EWS https://webmail.corp.com/ews/exchange.asmx");
    expect(connectionProblems({ imap: "Rejected", smtp: "Rejected" }, ewsServer, "ews")).toEqual(["Exchange EWS（webmail.corp.com）：Rejected."]);
    expect(toInput({ email: "a@corp.com", name: "A", password: "p", server: ewsServer }, "ews").server).toMatchObject({
      imapHost: "webmail.corp.com", smtpHost: "webmail.corp.com", imapPort: 443, smtpPort: 443, username: "a@corp.com",
    });
  });
});
