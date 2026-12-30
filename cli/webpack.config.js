const path = require('path');
const webpack = require('webpack');
const fs = require('fs');

// Custom plugin to preprocess ecb_cli.js and vsomeip.js before packaging
class PreprocessEcbCliPlugin {
    apply(compiler) {
        compiler.hooks.afterEmit.tapAsync('PreprocessEcbCliPlugin', (compilation, callback) => {
            if (process.platform === 'win32' && process.arch === 'x64') {
                fs.cpSync(path.resolve(__dirname, '../resources/lib/etas'),
                    path.resolve(__dirname, 'dist/etas'), { recursive: true });
            }
            for (const file of ['ecb_cli.js', 'vsomeip.js']) {
                const jsPath = path.resolve(__dirname, 'dist', file);
                const content = fs.readFileSync(jsPath, 'utf8');
                let processedContent = content.replace(
                    /path\.join\(__dirname\s*,\s*([^)]*)\)\.replace\(\s*["']app\.asar["']\s*,\s*["']app\.asar\.unpacked["']\s*\)/g,
                    'path.join(path.dirname(process.execPath), $1)'
                );
                //require: __webpack_require__("./out sync recursive"), to require:require
                processedContent = processedContent.replace(
                    /require:\s*__webpack_require__\s*\(\s*["']\.\/out\s+sync\s+recursive["']\s*\)/g,
                    'require:require'
                );
                fs.writeFileSync(jsPath, processedContent, 'utf8');
            }
            callback();
        });
    }
}

module.exports = {
    entry: {
        ecb_cli: path.resolve(__dirname, 'out', 'ecb_cli.js'),
        vsomeip: path.resolve(__dirname, 'out', 'vsomeip.js'),
    },
    mode: 'development',
    output: {
        path: path.resolve(__dirname, 'dist'),
        filename: '[name].js',
        library: {
            type: 'commonjs',
        },
        sourceMapFilename: '[name].js.map'
    },
    externalsPresets: {
        node: true,
    },
    resolve: {
        alias: {
            '@serialport/bindings-cpp': path.resolve(__dirname, './bindings-cpp.js'),
            bindings: path.resolve(__dirname, './node-bindings.js'),
        },
    },
    target: 'node',
    module: {
        rules: [
            {
                test: /\.node$/,
                use: [{
                    loader: 'node-loader',
                    options: {
                        name: '[name].[ext]',
                    }
                }]
            },


        ]
    },
    plugins: [
        new PreprocessEcbCliPlugin(),
        new webpack.DefinePlugin({
            'process.platform': JSON.stringify(process.platform),
        }),
    ],
    devtool: 'source-map'
};
