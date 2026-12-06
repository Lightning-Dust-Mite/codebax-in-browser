import { useLocation } from "@docusaurus/router";
import type { Props } from "@theme/BlogLayout";
import BlogLayout from "@theme-original/BlogLayout";
import type { ReactNode } from "react";

// The blog index (and its later pages) list posts under h2 headings with no h1. Add one heading
// for the list pages only; post pages already have their own h1.
const LIST_PAGE = /^\/blog(\/page\/\d+)?\/?$/;

export default function BlogLayoutWrapper(props: Props): ReactNode {
  const { pathname } = useLocation();
  const isList = LIST_PAGE.test(pathname);
  return (
    <BlogLayout {...props}>
      {isList ? <h1>Engineering blog</h1> : null}
      {props.children}
    </BlogLayout>
  );
}
