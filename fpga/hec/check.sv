`timescale 1ns / 1ps

module check(
    input        clk,
    input        rst,
    input [39:0] hdr,
    output       busy,
    output       err
    );

    logic [12:0] hec_rec;
    logic [12:0] hec_est;

    hec HEC(
        .clk(clk),
        .rst(rst),
        .hdr(hdr[39:13]),
        .busy(busy),
        .hec(hec_est)
    );

    always_ff @(posedge clk) begin
        if (rst)
            hec_rec <= hdr[12:0];
    end

    assign err = !busy & (hec_rec != hec_est);

endmodule