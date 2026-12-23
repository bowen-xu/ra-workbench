import { useRef, useState } from "react";
import { FileText } from "lucide-react";
import { ControlHint } from "../ControlHint";
import { useVisibleLayoutMeasurement } from "../layout/useVisibleLayoutMeasurement";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "../../ui";

export function TextEditorPath({ path }: { readonly path: string }): React.JSX.Element {
  const tailRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  useVisibleLayoutMeasurement(() => tailRef.current, element => setTruncated(element.scrollWidth > element.clientWidth));
  const parts = path.split(/[\\/]/).filter(Boolean);
  const root = parts.length > 1 ? parts[0] : undefined;
  const tail = (root === undefined ? parts : parts.slice(1)).join(" › ");
  const anchor = (
    <Breadcrumb className="text-editor-path" tabIndex={0} aria-label={path}>
      <FileText size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      <BreadcrumbList className="min-w-0 flex-nowrap gap-1 overflow-hidden">
        {root && (
          <>
            <BreadcrumbItem className="shrink-0">
              <span className="text-path-root">{root}</span>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="text-path-separator" />
          </>
        )}
        <BreadcrumbItem className="min-w-0 flex-1 overflow-hidden">
          <BreadcrumbPage className="min-w-0 flex-1 overflow-hidden font-normal text-muted-foreground">
            <span className="text-path-tail" ref={tailRef}>
              <bdi dir="ltr">{tail}</bdi>
            </span>
          </BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
  return truncated ? <ControlHint content={path}>{anchor}</ControlHint> : anchor;
}
