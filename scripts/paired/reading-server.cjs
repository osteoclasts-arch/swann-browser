const server = require('node:http').createServer((req, res) => {
  const id = Number(req.url.slice(1));
  if (![1, 2, 3, 4].includes(id)) {
    res.writeHead(404);
    return res.end();
  }
  res.setHeader('Content-Type', 'text/html;charset=utf-8');
  res.end(
    '<main>Study venue ' +
      id +
      ' Capacity ' +
      (id + 5) +
      ' Price ' +
      id * 1730 +
      ' KRW. Open Tuesday. ' +
      'Reservation includes water, whiteboard and seats. '.repeat(30) +
      'Evidence-' +
      id +
      '-end</main>',
  );
});
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
setTimeout(() => process.exit(0), 720000);
