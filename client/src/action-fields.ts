// Self-hosted stand-in for the Space SDK actionFields macro: field
// metadata spreads resolve to no extra input props (inputs carry
// their own attributes in the components).
interface FieldProps {
  [key: string]: FieldProps;
}
type ActionFields<T> = {
  [K in keyof T]: T[K] extends { request: { shape: infer S } }
    ? { [F in keyof S]: FieldProps }
    : Record<string, FieldProps>;
};

export function actionFields<T>(): ActionFields<T> {
  const field: FieldProps = new Proxy(
    {},
    { get: () => field },
  ) as FieldProps;
  return new Proxy({}, { get: () => field }) as ActionFields<T>;
}
