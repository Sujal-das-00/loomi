export default function ReportsPage() {
  const image = new Image();
  image.onload = () => {
    image.width = 1;
  };
  return <p>Reports</p>;
}
export function AuditPage() {
  return <p>Audit</p>;
}
