export function downloadJson(name, data) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2), '\n'], {
      type: 'application/json',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
