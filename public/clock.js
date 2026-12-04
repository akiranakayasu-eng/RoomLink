// 描画の時計。タブが裏に回っても間引かれにくいように Worker で回す
let timer;
onmessage = event => {
  clearInterval(timer);
  timer = setInterval(() => postMessage(0), event.data);
};
