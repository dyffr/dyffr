export type DigestPrefixMatch =
  | { readonly status: "hit"; readonly value: string }
  | { readonly status: "miss" }
  | { readonly status: "ambiguous" };
