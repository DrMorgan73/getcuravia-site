/* Credentials standard (DrMorgan, Dec 13 2026): show/hide eye toggle on
   every password field. Toggles the input type only — the value is never
   read, logged, or stored by this script. */
(function () {
  document.querySelectorAll("[data-eye-for]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var input = document.getElementById(btn.getAttribute("data-eye-for"));
      if (!input) return;
      var show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.setAttribute("aria-pressed", show ? "true" : "false");
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      input.focus();
    });
  });
})();
