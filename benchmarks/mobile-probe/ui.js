const out = document.getElementById("out");
document.getElementById("copy").onclick = () => {
  const fallback = () => {
    out.focus();
    out.select();
  };
  if (!navigator.clipboard) return fallback();
  navigator.clipboard.writeText(out.value).catch(fallback);
};
document.getElementById("dl").onclick = () => {
  const a = document.createElement("a");
  const url = URL.createObjectURL(new Blob([out.value], { type: "application/json" }));
  a.href = url;
  a.download = "cib63-probe-result.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
