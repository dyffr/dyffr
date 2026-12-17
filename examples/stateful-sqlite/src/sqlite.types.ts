export type SqliteTask = {
  readonly id: string;
  readonly title: string;
  readonly state: "open" | "done";
  readonly updatedAt: string;
};
