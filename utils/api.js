const axios = require('axios');

/**
 * axios wrapper that injects the api key and url from env
 */
async function request(method, route, data, args={}){
    // overwrite args with the api key
    // noting creation of new object to prevent leaking api key through mutation
    const config = {...args, headers: {...args.headers, 'x-api-key': process.env.NATHANLAI_API_KEY}};
    const apiRoute = new URL(route, process.env.NATHANLAI_API_URL);

    try {
        const apiResponse = await axios.request({
            method,
            url: apiRoute.toString(),
            data,
            ...config,
        });
        return apiResponse;
    } catch (error) {
        const status = error.response?.status;
        throw new Error(`API ${method.toUpperCase()} ${route} failed${status ? ` (${status})` : ''}: ${error.message}`, { cause: error });
    }
}

module.exports = {

    async get(route, args={}){
        return request('get', route, undefined, args);
    },

    async post(route, data, args={}){
        return request('post', route, data, args);
    },

    async put(route, data, args={}){
        return request('put', route, data, args);
    },

    async delete(route, args={}){
        return request('delete', route, undefined, args);
    }
}
