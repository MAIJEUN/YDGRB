import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * 윈도우에서 **잠깐** 나는 오류. 백신이나 백업 프로그램이 파일을 들여다보는 동안에는
 * 이름을 바꿀 수 없다. 조금 뒤에 다시 하면 된다.
 */
const BUSY_CODES: ReadonlySet<string | undefined> = new Set(["EPERM", "EACCES", "EBUSY"]);

/** 다시 해 볼 때까지(ms). 다 쓰면 포기한다 — 합쳐도 1초가 안 된다. */
const RETRY_DELAYS_MS = [20, 50, 100, 200, 400];

/** 아직 안 끝난 쓰기. 봇을 끌 때 기다린다. */
const writing = new Set<Promise<unknown>>();

/** 봇을 끌 때 쓰기를 기다려 주는 최대 시간. 멈춰 버린 디스크 때문에 안 꺼지면 안 된다. */
const SETTLE_LIMIT_MS = 5_000;

/**
 * 하고 있던 저장이 끝나기를 기다린다. **끄기 직전에** 부른다.
 *
 * 안 기다리면 화면에는 「됐다」 고 나갔는데 파일에는 안 남은 것이 생긴다.
 */
export async function settleWrites(): Promise<void> {
  const settled = (async () => {
    // 기다리는 사이에 새로 들어온 것도 마저 기다린다.
    while (writing.size > 0) await Promise.allSettled([...writing]);
  })();

  await Promise.race([settled, sleep(SETTLE_LIMIT_MS, undefined, { ref: false })]);
}

/**
 * 작은 JSON 파일 저장소.
 *
 * - 읽기는 메모리에 캐시한다 (이 프로세스만 파일을 건드린다고 가정).
 * - 쓰기는 큐로 직렬화해서 동시에 두 번 쓰이지 않게 한다.
 * - 임시 파일에 먼저 쓴 뒤 rename 하므로, 쓰는 도중에 죽어도 파일이 깨지지 않는다.
 * - 저장하지 못한 변경은 **없던 일이 된다.** 메모리에만 남으면 실패했다고 알린 것이 되어 있고,
 *   다음에 다른 것을 저장할 때 함께 파일로 새어 나간다.
 */
export class JsonFile<T> {
  readonly #filePath: string;
  readonly #createEmpty: () => T;

  #cache: T | undefined;
  /**
   * 처음 읽는 중인 것. 동시에 들어온 첫 읽기가 **같은 객체**를 받게 한다.
   *
   * 없으면 둘이 따로 파일을 읽어 캐시를 두 번 갈아 끼운다. 그 사이에 한쪽 객체에 쓴
   * 변경은 나중에 끼워진 (쓰기 전에 읽은) 객체에 덮여 사라진다.
   */
  #loading: Promise<T> | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(filePath: string, createEmpty: () => T) {
    this.#filePath = filePath;
    this.#createEmpty = createEmpty;
  }

  async read(): Promise<T> {
    if (this.#cache !== undefined) return this.#cache;

    this.#loading ??= this.#load().finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  async #load(): Promise<T> {
    let data: T;
    try {
      data = JSON.parse(await readFile(this.#filePath, "utf8")) as T;
    } catch (error) {
      // 파일이 아직 없을 때만 빈 값으로 시작한다. 깨진 JSON 은 조용히 덮어쓰지 않는다.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      data = this.#createEmpty();
    }

    this.#cache = data;
    return data;
  }

  /**
   * `mutate` 안에서 데이터를 고치면 저장까지 해 준다.
   * 여러 번 호출해도 하나씩 순서대로 실행되므로 읽고-고치고-쓰는 사이에 끼어들 수 없다.
   */
  async update<R>(mutate: (data: T) => R): Promise<R> {
    const task = this.#queue.then(async (): Promise<R> => {
      const data = await this.read();
      try {
        const result = mutate(data);
        await this.#flush(data);
        return result;
      } catch (error) {
        // 고치다 만 것을 버리고, 다음에 읽을 때 파일에서 다시 가져온다.
        this.#cache = undefined;
        throw error;
      }
    });

    // 하나가 실패해도 다음 작업까지 막히지 않게 체인은 이어 둔다.
    this.#queue = task.catch(() => undefined);

    writing.add(task);
    try {
      return await task;
    } finally {
      writing.delete(task);
    }
  }

  async #flush(data: T): Promise<void> {
    await mkdir(path.dirname(this.#filePath), { recursive: true });

    const temporary = `${this.#filePath}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await this.#replace(temporary);
  }

  async #replace(temporary: string): Promise<void> {
    for (const delay of RETRY_DELAYS_MS) {
      try {
        await rename(temporary, this.#filePath);
        return;
      } catch (error) {
        if (!BUSY_CODES.has((error as NodeJS.ErrnoException).code)) throw error;
        await sleep(delay);
      }
    }

    await rename(temporary, this.#filePath);
  }
}
