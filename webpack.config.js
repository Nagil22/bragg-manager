const path = require('path');
const HtmlWebpackPlugin = require('html-webpack-plugin');

module.exports = (_env, argv) => ({
  entry: './src/renderer/index.tsx',
  output: {
    path: path.resolve(__dirname, 'dist-renderer'),
    filename: 'renderer.js',
  },
  target: 'web',
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        exclude: /node_modules/,
        use: 'ts-loader',
      },
    ],
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
  },
  plugins: [
    new HtmlWebpackPlugin({
      template: './src/renderer/index.html',
      dev: argv.mode !== 'production',
    }),
  ],
  devServer: {
    port: 9000,
    hot: true,
  },
});
