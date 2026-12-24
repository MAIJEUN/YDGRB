/**
 * 같은 화면을 고치는 일을 **하나로 모은다.**
 *
 * 여럿이 몰려 누르는 화면(국민투표의 표 · 오늘 출헉한 사람)을 누를 때마다 따로 고치면
 * 두 가지가 어긋난다.
 *
 *   · 디스코드의 편집 제한에 걸려 줄이 밀리고, 숫자가 한참 늦게 따라온다.
 *   · 먼저 나간 옛 화면이 늦게 도착해 새 화면을 덮는다.
 *
 * 그래서 화면 하나에 한 번에 하나만 고친다. 고치는 동안 들어온 것은 다 고친 뒤 **한 번만**
 * 더 그린다. 그리는 쪽이 그때그때 저장된 것을 읽으면, 마지막 한 번에 전부 담긴다.
 */
export class Repaint {
  readonly #jobs = new Map<string, { again: boolean; done: Promise<void> }>();

  /** `paint` 로 그린다. 이미 그리는 중이면 끝난 뒤 한 번 더 그리게 해 두고 함께 기다린다. */
  async run(key: string, paint: () => Promise<void>): Promise<void> {
    const running = this.#jobs.get(key);
    if (running !== undefined) {
      running.again = true;
      await running.done;
      return;
    }

    const job = { again: true, done: Promise.resolve() };
    this.#jobs.set(key, job);

    job.done = (async () => {
      try {
        while (job.again) {
          job.again = false;
          await paint();
        }
      } finally {
        this.#jobs.delete(key);
      }
    })();

    await job.done;
  }

  /**
   * 고치던 것이 끝나기를 기다린다. 고치는 중이 아니면 바로 돌아온다.
   *
   * 고치다 터진 것은 고치라고 한 쪽이 받는다. 기다리기만 하는 쪽까지 멈추게 하지 않는다.
   */
  async settle(key: string): Promise<void> {
    await this.#jobs.get(key)?.done.catch(() => undefined);
  }
}
