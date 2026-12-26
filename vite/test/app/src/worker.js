self.onmessage = ({ data }) => {
  throw new Error(`The worker failed for ${data}`);
};
