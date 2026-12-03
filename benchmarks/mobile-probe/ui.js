const out = document.getElementById("out");
document.getElementById("copy").onclick = () => {
  navigator.clipboard?.writeText(out.value).catch(() => out.select());
};
document.getElementById("dl").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([out.value], { type: "application/json" }));
  a.download = "cib63-probe-result.json";
  a.click();
};
