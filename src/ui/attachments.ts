import { AttachmentBuilder, ComponentType } from "discord.js";
import type { Attachment, Message, ReadonlyCollection, Snowflake } from "discord.js";

/**
 * 화면에 붙는 파일 하나.
 *
 * 소원의 첨부도, 퀴즈의 그림도 이 모양이다 — 이름과 URL, 그리고 이미지인지 아닌지.
 * 그것 말고는 여기서 알 필요가 없다.
 */
export interface Attached {
  readonly name: string;
  readonly url: string;
  readonly size: number;
  readonly contentType: string | null;
}

/**
 * 모달로 올라온 파일을 화면에 붙이는 일.
 *
 * 두 곳이 쓴다 — [소원](../wish/)의 첨부와 [퀴즈](../games/answer.ts)의 그림.
 *
 * 모달로 올라온 파일은 **임시 업로드**라서 그대로 두면 URL 이 만료된다.
 * 그래서 소원을 채널에 올릴 때 봇 메시지에 다시 첨부해 영구 파일로 만든다.
 *
 * 미리보기는 컨테이너 안의 이미지 묶음(MediaGallery)과 File 컴포넌트로 그린다.
 * Components V2 메시지에서는 컴포넌트가 가리킨 첨부만 그려지므로 두 벌로 보이지 않는다.
 *
 * 단, 메시지를 수정할 때는 남길 첨부를 id 로 명시해야 `attachment://` 참조가 풀리지 않는다
 * (`keptAttachments` 참고).
 */

export function isImage(file: Pick<Attached, "contentType">): boolean {
  return file.contentType?.startsWith("image/") === true;
}

/** `attachment://` 로 참조하려면 이름이 안전하고 서로 겹치지 않아야 한다. */
function sanitize(name: string): string {
  const cleaned = name.replace(/\s+/gu, "_").replace(/[^\w.\-가-힣]/gu, "");
  return cleaned === "" ? "file" : cleaned.slice(-80);
}

function withSuffix(name: string, index: number): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? `${name}_${index}` : `${name.slice(0, dot)}_${index}${name.slice(dot)}`;
}

/**
 * 받은 파일 목록을 겹치지 않는 이름으로 정리한다.
 *
 * 모달 제출로 온 묶음(Collection)도, 슬래시 옵션으로 온 것을 모은 배열도 받는다. 둘을
 * 합칠 때는 **합친 뒤에** 한 번에 넣어야 한다 — 따로 정리하면 `image.png` 가 둘 생겨
 * `attachment://` 가 어느 것을 가리키는지 흐려진다.
 */
export function prepareUploads(
  uploaded: ReadonlyCollection<Snowflake, Attachment> | readonly Attachment[] | null,
): Attached[] {
  if (uploaded === null) return [];

  const used = new Set<string>();

  return Array.from(uploaded.values(), (file) => {
    const base = sanitize(file.name);

    let name = base;
    let counter = 2;
    while (used.has(name.toLowerCase())) {
      name = withSuffix(base, counter);
      counter += 1;
    }
    used.add(name.toLowerCase());

    return { name, url: file.url, size: file.size, contentType: file.contentType };
  });
}

/** 채널에 보낼 때 함께 올릴 파일. URL 을 주면 discord.js 가 받아서 다시 올려 준다. */
export function toUploadFiles(files: readonly Attached[]): AttachmentBuilder[] {
  return files.map((file) => new AttachmentBuilder(file.url, { name: file.name }));
}

// ─────────────────────────────────────────────────────────────
// 이미 나간 메시지를 고칠 때
//
// Components V2 메시지는 **첨부 목록(`message.attachments`)이 비어 돌아온다.** 그림이
// 어디에도 없는 것이 아니라 컴포넌트 안에 있다 — 풀린 CDN 주소와 첨부 id 로. 그래서
// 목록만 믿고 고치면 빈 목록이 나가고, 디스코드는 그걸 「첨부를 전부 지우라」로 읽는다.
// ─────────────────────────────────────────────────────────────

/** 컴포넌트를 훑는 데 필요한 것만. 검사가 이 모양으로 가짜 메시지를 만든다. */
type Shown = Partial<Pick<Message, "components" | "attachments">>;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** 쿼리(서명·만료)를 뗀 주소. 같은 파일인지 견줄 때 쓴다. */
const bare = (url: string): string => url.split("?")[0] ?? url;

/** 디스코드에 올라간 첨부의 주소 — `…/attachments/<채널>/<첨부 id>/<이름>` */
const CDN_FILE = /^https:\/\/(?:cdn|media)\.discordapp\.(?:com|net)\/attachments\/\d+\/(\d+)\/([^/?#]+)/u;

/** 그림을 담는 칸(`media`)과 파일 카드(`file`)의 이름. 컴포넌트마다 이 둘뿐이다. */
export type MediaKey = "media" | "file";

export function isMediaKey(key: string): key is MediaKey {
  return key === "media" || key === "file";
}

/**
 * 받아 온 미디어 칸의 주소를 **다시 보낼 수 있는 것**으로 바꾼다.
 *
 * 첨부 이름을 알면 처음 보낼 때처럼 `attachment://이름` 이다. 모르면 그림은 풀린 주소
 * 그대로 두고(첨부를 남기는 한 그 주소는 살아 있다), 파일 카드는 `attachment://` 만
 * 받으므로 카드에 적힌 이름을 쓴다.
 */
export function resendUrl(message: Shown, key: MediaKey, holder: Json): string {
  const media = isObject(holder[key]) ? holder[key] : {};
  const url = text(media["url"]) ?? "";
  const files = Array.from(message.attachments?.values() ?? []);

  const id = text(media["attachment_id"]);
  const known = files.find((file) => file.id === id || bare(file.url) === bare(url))?.name;
  if (known !== undefined) return `attachment://${known}`;
  if (key === "media" || url.startsWith("attachment://")) return url;

  const name = text(holder["name"]) ?? CDN_FILE.exec(url)?.[2];
  return name === undefined ? url : `attachment://${name}`;
}

/** 메시지에 걸린 미디어 칸을 위에서부터 하나씩. */
function* mediaHolders(message: Shown): Generator<{ readonly key: MediaKey; readonly holder: Json }> {
  const queue: unknown[] = (message.components ?? []).map((component) => component.toJSON());

  while (queue.length > 0) {
    const node = queue.shift();
    if (Array.isArray(node)) queue.unshift(...node);
    if (!isObject(node)) continue;

    for (const key of ["media", "file"] as const) if (isObject(node[key])) yield { key, holder: node };
    queue.unshift(...Object.entries(node).filter(([key]) => !isMediaKey(key)).map(([, value]) => value));
  }
}

/** 그 메시지에 걸려 있는 그림과 파일. 화면을 다시 그릴 때 그대로 이어 건다. 머리의 작은 그림은 뺀다. */
export function shownMedia(message: Shown): { readonly images: string[]; readonly files: string[] } {
  const found = Array.from(mediaHolders(message)).filter(
    ({ holder }) => holder["type"] !== ComponentType.Thumbnail,
  );
  const pick = (wanted: MediaKey): string[] =>
    found.filter(({ key }) => key === wanted).map(({ key, holder }) => resendUrl(message, key, holder));

  return { images: pick("media"), files: pick("file") };
}

/** 메시지를 수정할 때 **그대로 남길** 첨부의 id. 목록에 없으면 컴포넌트에서 찾는다. */
export function retained(message: Shown): { id: Snowflake }[] {
  const ids = new Set<Snowflake>(Array.from(message.attachments?.values() ?? [], (file) => file.id));

  for (const { key, holder } of mediaHolders(message)) {
    const media = holder[key] as Json;
    const id = text(media["attachment_id"]) ?? CDN_FILE.exec(text(media["url"]) ?? "")?.[1];
    if (id !== undefined) ids.add(id);
  }

  return Array.from(ids, (id) => ({ id }));
}

/**
 * 수정 요청에 얹을 `attachments` 칸.
 *
 * 붙어 있던 첨부를 id 그대로 다시 넘겨 주면 새로 올리지 않고 유지된다. **하나도 못
 * 찾았으면 칸을 만들지 않는다** — 안 실은 것은 「건드리지 말라」 지만, 빈 배열은
 * 「전부 지우라」 다.
 */
export function keptAttachments(message: Shown): { attachments?: { id: Snowflake }[] } {
  const attachments = retained(message);
  return attachments.length === 0 ? {} : { attachments };
}

/**
 * 전송된 메시지에서 **영구** 첨부 정보를 읽어 온다 (URL 이 임시 업로드가 아닌 것으로 바뀐다).
 *
 * V2 메시지면 비어 있을 수 있다. 그때는 「첨부가 없다」 가 아니라 「모른다」 이므로, 이미
 * 알고 있던 것을 이 빈 목록으로 덮으면 안 된다.
 */
export function fromMessage(message: Message): Attached[] {
  return Array.from(message.attachments.values(), (file) => ({
    name: file.name,
    url: file.url,
    size: file.size,
    contentType: file.contentType,
  }));
}

/**
 * 컨테이너 안 이미지 묶음(MediaGallery)이 가리킬 참조.
 *
 * CDN URL 대신 `attachment://` 를 쓴다. Components V2 메시지에서는 컴포넌트가 가리킨 첨부만
 * 그려지므로, 이렇게 하면 첨부로 한 번 · 묶음으로 한 번 두 벌로 보이는 일이 없다.
 */
export function galleryImages(files: readonly Attached[]): string[] {
  return files.filter((file) => isImage(file)).map((file) => `attachment://${file.name}`);
}

/** 이미지가 아닌 첨부 — File 컴포넌트로 카드처럼 표시된다. */
export function galleryFiles(files: readonly Attached[]): string[] {
  return files.filter((file) => !isImage(file)).map((file) => `attachment://${file.name}`);
}
