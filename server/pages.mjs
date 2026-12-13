const baseStyle = `*{box-sizing:border-box}body{margin:0;background:#f6f5fa;color:#302d3b;font:15px/1.65 "PingFang SC",system-ui,sans-serif}button,input,textarea{font:inherit}button{cursor:pointer;border:1px solid #d5d1e0;border-radius:7px;background:white;padding:7px 13px}button.active,button[type=submit]{background:#6654bf;color:white}input,textarea{border:1px solid #ccc6da;border-radius:6px;padding:9px;max-width:100%}h1{font-size:23px;margin:0}p{margin:8px 0}.login{max-width:410px;margin:15vh auto;padding:32px;background:white;border:1px solid #e3dfea;border-radius:15px}.login label,.login button{display:block;margin:14px 0}.login input[type=text],.login input[type=password]{display:block;width:100%;margin-top:4px}#err{color:#a52d37}@media(max-width:760px){.login{margin:12vh 16px}}`;
const page = (title, body, js) =>
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>' +
  title +
  "</title><style>" +
  baseStyle +
  "</style>" +
  body +
  "<script>" +
  js +
  "</script></html>";
export const loginPage = page(
  "登录 PaperSail",
  '<button id="languageSwitch" style="position:absolute;top:16px;right:16px">English</button><form class="login" id="form"><h1 style="display:flex;align-items:center;gap:9px"><svg viewBox="0 0 32 32" width="25" height="25" aria-hidden="true"><path fill="#5943c0" d="M15 2v19H3z"/><path fill="#a697ff" d="M18 8l10 13H18z"/><path fill="#4833a0" d="M1 23h30l-7 7H8z"/></svg><span>登录 PaperSail</span></h1><p>进入你的个人产品工作空间。</p><label>账号<input name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label><label>密码<input name="password" type="password" autocomplete="current-password" required></label><label><input name="remember" type="checkbox" checked> 在此设备上保持登录 30 天</label><button type="submit">登录</button><p id="err" role="status"></p></form>',
  `const form = document.getElementById('form');
const switcher = document.getElementById("languageSwitch");
const key = "papersail.language";
const locale = localStorage.getItem(key) || (navigator.language.startsWith("en") ? "en" : "zh-CN");
if (locale === "en") {
  document.documentElement.lang = "en";
  document.title = form.querySelector('h1 span').textContent = "Sign in to PaperSail";
  switcher.textContent = "简体中文";
  form.querySelector("p").textContent = "Your product workspace";
  form.elements.username.previousSibling.data = "Username";
  form.elements.password.previousSibling.data = "Password";
  form.elements.remember.nextSibling.data = " Stay signed in for 30 days";
  form.querySelector("button").textContent = "Sign in";
}
switcher.onclick = () => {
  localStorage.setItem(key, locale === "en" ? "zh-CN" : "en");
  location.reload();
};
const loginStatus = document.getElementById('err');
form.onsubmit = async (event) => {
  event.preventDefault();
  const fields = new FormData(form);
  const button = form.querySelector('button');
  button.disabled = true;
  loginStatus.textContent = '';
  try {
    const response = await fetch('./api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: fields.get('username'),
        password: fields.get('password'),
        remember: fields.has('remember')
      })
    });
    if (!response.ok) throw Error((await response.json()).error);
    location.reload();
  } catch (error) {
    loginStatus.textContent = locale === "en" ? (error.message === "账号或密码不正确" ? "Incorrect username or password" : "Sign-in failed. Try again.") : error.message;
    button.disabled = false;
  }
}`,
);
