/**
 * Two agents and a person on one desktop: nobody gets the input of another one, and the person keeps the focus.
 *
 *   node test/live/agents.ts /mnt/c/drivers/cua-driver.exe
 *
 * It runs in WSL, as parity.ts. A window over the two test windows stands for the work of the person.
 */
import { setTimeout as delay } from "node:timers/promises";
import { Agent, type LogWindow, openCover, withFolder } from "./desk.ts";

const driver = process.argv[2] ?? "";
let failed = false;
const report = (name: string, works: boolean, seen = "") => {
  failed ||= !works;
  console.log(
    `| ${name} | ${works ? "works" : `**fails**: ${seen.replaceAll("\n", " / ").slice(0, 400)}`} |`,
  );
};

/** The last text that the field "Name" had. */
const typed = async (agent: Agent) =>
  (await agent.window.read())
    .match(/^name .*$/gm)
    ?.at(-1)
    ?.slice(5) ?? "";

await withFolder(async (folder) => {
  const [a, b] = [new Agent(folder, "A", driver), new Agent(folder, "B", driver)];
  let person: LogWindow | undefined;
  try {
    for (const agent of [a, b]) {
      const { text, failed } = await agent.start();
      if (failed) throw new Error(text);
    }
    person = await openCover(folder, "person", driver);

    const refs = await Promise.all([a, b].map((agent) => agent.ref("textbox", "Name")));
    const begin = (await person.read()).length;
    const write = async (agent: Agent, ref: string, letter: string) => {
      const answers = [];
      for (let n = 0; n < 5; n++)
        answers.push(await agent.axi("type", ref, letter.repeat(20), "--real"));
      return answers.filter((answer) => answer.failed).map((answer) => answer.text);
    };
    const faults = await Promise.all([write(a, refs[0]!, "a"), write(b, refs[1]!, "b")]);
    await delay(500);
    for (const [agent, letter, fault] of [
      [a, "a", faults[0]],
      [b, "b", faults[1]],
    ] as const) {
      const text = await typed(agent);
      report(
        `${agent.label} types while the other types`,
        text === letter.repeat(100),
        `${text} ${fault}`,
      );
    }
    const news = (await person.read()).slice(begin);
    report("the person gets no keys", !/cover text/.test(news), news);
    report("the focus returns to the person", news.endsWith("has the focus\n"), news);

    const other = await b.axi("list");
    const window = /\b(w\d+)\b[^\n]*parity A/.exec(other.text)?.[1] ?? "";
    const taken = await b.axi("press", window, "Enter");
    report(
      "a window of another agent refuses",
      taken.failed && /uses/.test(taken.text),
      taken.text,
    );
  } finally {
    person?.close();
    await Promise.all([a.close(), b.close()]);
  }
});
process.exitCode = failed ? 1 : 0;
